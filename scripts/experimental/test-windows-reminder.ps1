$ErrorActionPreference = 'Stop'
$script = Join-Path $PSScriptRoot 'windows-reminder.ps1'
$windowsPowerShell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$trialId = [Guid]::NewGuid().ToString('D')
$otherId = [Guid]::NewGuid().ToString('D')

function Invoke-Trial($operation, $id, $at) {
  $arguments = @('-NoProfile', '-NonInteractive', '-File', $script, '-Operation', $operation, '-ReminderId', $id)
  if ($at) { $arguments += @('-AtUtc', $at) }
  $result = & $windowsPowerShell @arguments
  if ($LASTEXITCODE -ne 0) { throw "$operation failed with exit $LASTEXITCODE" }
  return ($result | ConvertFrom-Json)
}

function Assert-Queued($id, $expected) {
  $queue = (Invoke-Trial Status $id).scheduledUtc
  if ($queue.Count -ne 1 -or [DateTimeOffset]::Parse($queue[0]) -ne [DateTimeOffset]::Parse($expected)) {
    throw 'Expected exactly one entry at the specified time after the scheduling process exited.'
  }
}

$first = [DateTimeOffset]::UtcNow.AddMinutes(30).ToString('yyyy-MM-ddTHH:mm:ssZ')
$second = [DateTimeOffset]::UtcNow.AddMinutes(40).ToString('yyyy-MM-ddTHH:mm:ssZ')
try {
  Invoke-Trial Schedule $trialId $first | Out-Null
  Invoke-Trial Schedule $otherId $first | Out-Null
  Assert-Queued $trialId $first
  Invoke-Trial Schedule $trialId $second | Out-Null
  Invoke-Trial Schedule $trialId $second | Out-Null
  Assert-Queued $trialId $second
  Assert-Queued $otherId $first
  Invoke-Trial Cancel $trialId | Out-Null
  Invoke-Trial Cancel $trialId | Out-Null
  if ((Invoke-Trial Status $trialId).scheduledUtc.Count -ne 0) { throw 'Expected an empty queue for the cancelled rule.' }
  Assert-Queued $otherId $first
} finally {
  try { Invoke-Trial Cancel $trialId | Out-Null }
  finally { Invoke-Trial Cancel $otherId | Out-Null }
}
if ((Invoke-Trial Status $otherId).scheduledUtc.Count -ne 0) { throw 'Test cleanup failed.' }
Write-Output 'Windows queue PASS: process exit, reschedule, repeat, cancel, isolation and cleanup.'
