<script context="module" lang="ts">
  const formatter = new Intl.NumberFormat();
</script>

<script lang="ts">
  import {
    DataFieldType,
    type DataField,
    type DataValue,
    type Optional,
  } from "src/lib/dataframe/dataframe";

  export let value: Optional<DataValue>;
  export let field: DataField;
</script>

{#if field.type === DataFieldType.Number && !field.repeated && typeof value === "number"}
  {formatter.format(value)}
{/if}
