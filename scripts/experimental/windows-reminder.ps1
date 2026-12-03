# This prototype uses the installed standard Obsidian application's Windows identity.
[CmdletBinding()]
param(
  [Parameter(Mandatory)] [ValidateSet('Schedule','Cancel','Status')] [string] $Operation,
  [Parameter(Mandatory)] [Guid] $ReminderId,
  [string] $AtUtc
)

$ErrorActionPreference = 'Stop'
$appId = 'md.obsidian'
if ($ReminderId -eq [Guid]::Empty) { throw 'A non-empty reminder ID is required.' }
if ($Operation -ne 'Schedule' -and $PSBoundParameters.ContainsKey('AtUtc')) {
  throw 'AtUtc applies only to Schedule.'
}
$delivery = $null
if ($Operation -eq 'Schedule') {
  $formats = [string[]] @('yyyy-MM-ddTHH:mm:ssZ', 'yyyy-MM-ddTHH:mm:ss.fffZ')
  $delivery = [DateTimeOffset]::ParseExact($AtUtc, $formats, [Globalization.CultureInfo]::InvariantCulture,
    [Globalization.DateTimeStyles]::AssumeUniversal)
  # Windows can round delivery times in the queue. Use whole seconds throughout.
  $delivery = [DateTimeOffset]::FromUnixTimeSeconds($delivery.ToUnixTimeSeconds())
  if ($delivery -lt [DateTimeOffset]::UtcNow.AddSeconds(2)) { throw 'Choose a future delivery time.' }
}
if (!(Get-StartApps | Where-Object AppID -eq $appId | Select-Object -First 1)) {
  throw 'The standard Obsidian Start menu entry is required for this prototype.'
}

$hash = [Security.Cryptography.SHA256]::Create()
try { $digest = [Convert]::ToBase64String($hash.ComputeHash($ReminderId.ToByteArray())).Replace('+', '-').Replace('/', '_') }
finally { $hash.Dispose() }
# WinRT rejects a 16-character scheduled developer ID on Windows 10.
$notificationId = 'pp' + $digest.Substring(0, 13)
$manager = [Windows.UI.Notifications.ToastNotificationManager, Windows.UI.Notifications, ContentType=WindowsRuntime]
$notifier = $manager::CreateToastNotifier($appId)

function Get-ReminderEntries {
  $notifier.GetScheduledToastNotifications() | Where-Object Id -eq $notificationId
}

$mutex = [Threading.Mutex]::new($false, "Local\ProjectsPlus.WindowsReminder.$notificationId")
$locked = $false
try {
  try { $locked = $mutex.WaitOne([TimeSpan]::FromSeconds(10)) }
  catch [Threading.AbandonedMutexException] { $locked = $true }
  if (!$locked) { throw 'The reminder is busy.' }

  $before = @(Get-ReminderEntries)
  if ($Operation -eq 'Schedule') {
    $matching = @($before | Where-Object { $_.DeliveryTime.ToUnixTimeSeconds() -eq $delivery.ToUnixTimeSeconds() })
    if ($matching.Count -eq 0) {
      $xml = [Windows.Data.Xml.Dom.XmlDocument, Windows.Data.Xml.Dom.XmlDocument, ContentType=WindowsRuntime]::new()
      $xml.LoadXml('<toast><visual><binding template="ToastGeneric"><text>Projects Plus</text><text>Scheduled reminder</text></binding></visual></toast>')
      $toast = [Windows.UI.Notifications.ScheduledToastNotification, Windows.UI.Notifications, ContentType=WindowsRuntime]::new($xml, $delivery)
      $toast.Id = $notificationId
      $notifier.AddToSchedule($toast)
    }
    # Add first so a refusal leaves the previous time intact. Keep one entry at the requested time.
    $queued = @(Get-ReminderEntries)
    if (!($queued | Where-Object { $_.DeliveryTime.ToUnixTimeSeconds() -eq $delivery.ToUnixTimeSeconds() })) {
      throw 'Windows did not retain the requested replacement.'
    }
    $kept = $false
    foreach ($entry in $queued) {
      if (!$kept -and $entry.DeliveryTime.ToUnixTimeSeconds() -eq $delivery.ToUnixTimeSeconds()) { $kept = $true }
      else { $notifier.RemoveFromSchedule($entry) }
    }
  } elseif ($Operation -eq 'Cancel') {
    foreach ($entry in $before) { $notifier.RemoveFromSchedule($entry) }
  }

  $remaining = @(Get-ReminderEntries)
  if ($Operation -eq 'Schedule' -and ($remaining.Count -ne 1 -or
      $remaining[0].DeliveryTime.ToUnixTimeSeconds() -ne $delivery.ToUnixTimeSeconds())) { throw 'Windows did not retain the requested time.' }
  if ($Operation -eq 'Cancel' -and $remaining.Count -ne 0) { throw 'Windows did not cancel the reminder.' }
  [PSCustomObject] @{
    operation = $Operation
    id = $ReminderId.ToString('D')
    scheduledUtc = @($remaining | ForEach-Object { $_.DeliveryTime.ToUniversalTime().ToString('o') })
  } | ConvertTo-Json -Compress
} finally {
  if ($locked) { $mutex.ReleaseMutex() }
  $mutex.Dispose()
}
