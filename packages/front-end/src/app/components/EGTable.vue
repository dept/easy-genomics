<script setup lang="ts">
  interface ActionItem {
    label: string;
    click: Function;
  }

  export type TableSort = { column: string; direction: 'asc' | 'desc' };

  const props = withDefaults(
    defineProps<{
      tableData: any[];
      columns: any[];
      isLoading?: boolean;
      actionItems?: () => ActionItem[];
      showPagination?: boolean;
      rowClickAction?: (rowItem: any) => void | undefined;
      noResultsMsg?: string;
      canSelect?: boolean;
      labelledBy?: string;
      /** Last column holds a control, not a 50px icon. */
      wideLastColumn?: boolean;
      /**
       * Flexible leading columns; Favourite and Run (last two) stay narrow and centered.
       * Use when columns end with [favourite, run] in that order.
       */
      narrowRunAndFavouriteColumns?: boolean;
      /** Extra trailing icon columns to keep narrow when the flag above is on. */
      narrowTrailingIconCount?: number;
    }>(),
    {
      showPagination: true,
      noResultsMsg: 'No results found',
      narrowRunAndFavouriteColumns: false,
      narrowTrailingIconCount: 2,
      wideLastColumn: false,
    },
  );

  function onRowKeydown(event: KeyboardEvent, row: any) {
    if (!props.rowClickAction) return;
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      props.rowClickAction(row);
    }
  }

  function rowAriaLabel(row: any): string | undefined {
    if (!props.rowClickAction) return undefined;
    const name = row?.RunName ?? row?.WorkflowName ?? row?.name;
    return name ? `View details for ${name}` : 'View details';
  }

  const sort = defineModel<TableSort>('sort');

  const page = ref(1);
  const rowsPerPage = ref(10);
  const selected = props.canSelect ? ref([]) : ref(null);

  const end = computed(() => Math.min(start.value + rowsPerPage.value, totalRows.value));
  const rows = computed(() => {
    if (totalRows.value > 0) return props.tableData.slice(start.value, end.value);
    return [];
  });
  const showingResultsMsg = computed(() => {
    if (totalRows.value > 0) {
      return `Showing ${start.value + 1}-${end.value} of ${totalRows.value} results`;
    }
    return '';
  });
  const start = computed(() => (page.value - 1) * rowsPerPage.value);
  const totalRows = computed(() => props.tableData.length || 0);
  const totalPages = computed(() => Math.ceil(totalRows.value / rowsPerPage.value));

  watch(
    page,
    (newPage) => {
      if (newPage < 1) page.value = 1;
      else if (totalPages.value > 0 && newPage > totalPages.value) page.value = totalPages.value;
    },
    { immediate: true, flush: 'sync' },
  );

  watch(
    () => props.tableData,
    (_newTableData: any) => {
      // when table data changes, reset to page 1
      page.value = 1;
    },
    { immediate: true },
  );
</script>

<template>
  <UCard
    class="rounded-2xl border-none shadow-none"
    :class="{
      'eg-table--wide-last': wideLastColumn,
      'eg-table--narrow-run-favourite': narrowRunAndFavouriteColumns,
      'eg-table--narrow-trailing-3': narrowRunAndFavouriteColumns && narrowTrailingIconCount >= 3,
      'eg-table--narrow-trailing-4': narrowRunAndFavouriteColumns && narrowTrailingIconCount >= 4,
    }"
    :ui="{ body: 'p-0' }"
    :aria-busy="isLoading"
  >
    <div v-if="isLoading" class="sr-only" role="status">Loading table data…</div>
    <UTable
      :aria-labelledby="labelledBy"
      :ui="{
        tr: {
          active: ` ${rowClickAction ? 'hover:bg-gray-50 cursor-pointer' : 'hover:bg-white cursor-default'}`,
        },
      }"
      @select="rowClickAction ? rowClickAction($event) : undefined"
      class="rounded-2xl"
      :rows="rows"
      :columns="columns"
      v-model:sort="sort"
      sort-mode="manual"
      sort-asc-icon="i-heroicons-chevron-up-20-solid"
      sort-desc-icon="i-heroicons-chevron-down-20-solid"
      :sort-button="{
        icon: 'i-heroicons-chevron-up-down-20-solid',
        trailing: true,
        square: false,
        color: 'gray',
        variant: 'ghost',
        class: '-m-1.5',
      }"
      :loading="isLoading"
      :loading-state="{ icon: '', label: '' }"
      v-model="selected"
    >
      <!-- Custom columns can be passed in as slots from parent -->
      <template v-for="(_, slotName) in $slots" #[slotName]="slotData">
        <slot :name="slotName" v-bind="slotData"></slot>
      </template>

      <template #default="{ row }">
        <tr
          :class="
            rowClickAction
              ? 'focus-visible:outline-primary-500 focus:outline-none focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-[-2px]'
              : ''
          "
          :tabindex="rowClickAction ? 0 : undefined"
          :role="rowClickAction ? 'button' : undefined"
          :aria-label="rowAriaLabel(row)"
          @keydown="rowClickAction ? onRowKeydown($event, row) : undefined"
        >
          <td v-for="(column, index) in columns" :key="index">
            <slot :name="column.key + '-data'" :row="row">{{ row[column.key] }}</slot>
          </td>
        </tr>
      </template>

      <template #actions-data="{ row }">
        <EGActionButton v-if="actionItems" :items="actionItems(row)" @click="$event.stopPropagation()" />
      </template>

      <template #empty-state>
        <div class="text-muted flex h-12 items-center justify-center font-normal" v-if="!isLoading">
          {{ noResultsMsg }}
        </div>
      </template>
    </UTable>
  </UCard>

  <div
    class="text-muted flex h-16 flex-wrap items-center justify-between"
    v-if="showPagination && rowsPerPage > 1 && !isLoading"
  >
    <div class="text-xs leading-5">{{ showingResultsMsg }}</div>
    <div class="flex justify-end px-3" v-if="totalRows > rowsPerPage">
      <UPagination v-model="page" :page-count="rowsPerPage" :total="totalRows" />
    </div>
  </div>
</template>

<style scoped lang="scss">
  /* Fixed layout: auto remeasured columns from visible content (sort/page/long names). */
  :deep(table) {
    font-family: 'Inter', sans-serif;
    font-size: 14px;
    width: 100%;
    table-layout: fixed;

    thead {
      th {
        white-space: nowrap;
      }

      button {
        color: #111111;
        justify-content: flex-start;
        column-gap: 0.25rem;
        width: auto;
        white-space: nowrap;
        font-weight: 600;
        background-color: transparent;
      }

      /* Inactive sort icon stays light grey, next to the label. Active sort is one dark arrow. */
      button > :last-child {
        color: #c2c2c2;
        width: 0.875rem !important;
        height: 0.875rem !important;
      }

      th[aria-sort='ascending'] button > :last-child,
      th[aria-sort='descending'] button > :last-child {
        color: #111111;
      }

      tr {
        background-color: #efefef;

        th:first-child {
          padding-left: 40px;
          width: 320px;
        }

        th:not(:only-child):last-child {
          text-align: right;
          padding-right: 40px;
        }
      }
    }

    tbody tr {
      td {
        padding-top: 22px;
        padding-bottom: 22px;
      }
    }

    tbody tr td:nth-child(1) {
      color: black;
      font-weight: 500;
      padding-left: 40px;
      white-space: normal;
      min-width: 0;
      overflow-wrap: break-word;
    }

    tbody tr td:not(:first-child) {
      font-size: 12px;
      color: #666666;
      white-space: normal;
      min-width: 0;
      overflow-wrap: break-word;
    }

    tbody tr td:not(:only-child):last-child {
      width: 50px;
      padding-right: 40px;
      text-align: right;
    }
  }

  .eg-table--wide-last :deep(table) {
    thead tr th:first-child {
      width: auto;
    }

    thead tr th:not(:only-child):last-child,
    tbody tr td:not(:only-child):last-child {
      width: 14rem;
      padding-right: 1.5rem;
      text-align: left;
    }
  }

  /*
   * Leading columns flexible; Favourite + Run (last two) narrow and centered.
   * Do NOT use display:flex on th/td — it breaks table layout and stacks columns.
   */
  .eg-table--narrow-run-favourite :deep(table) {
    table-layout: fixed;
    width: 100%;

    thead tr th:first-child {
      width: 28%;
      min-width: 0;
      padding-left: 40px;
      text-align: left;
    }

    thead tr th:not(:nth-last-child(-n + 2)) {
      min-width: 0;
      text-align: left;
    }

    thead tr th:nth-last-child(2),
    thead tr th:nth-last-child(1),
    tbody tr td:nth-last-child(2),
    tbody tr td:nth-last-child(1) {
      text-align: center !important;
      vertical-align: middle;
      padding-top: 0.875rem;
      padding-bottom: 0.875rem;
      padding-left: 0.75rem;
      padding-right: 0.75rem;
      box-sizing: border-box;
    }

    thead tr th:nth-last-child(2),
    tbody tr td:nth-last-child(2) {
      width: 9.5rem;
    }

    thead tr th:nth-last-child(1),
    tbody tr td:nth-last-child(1) {
      width: 5.5rem;
      white-space: nowrap;
      padding-right: 0.75rem;
    }

    thead tr th:nth-last-child(2) button,
    thead tr th:nth-last-child(1) button {
      margin-left: auto;
      margin-right: auto;
    }

    tbody tr td:first-child {
      width: 28%;
      min-width: 0;
      overflow-wrap: anywhere;
      word-break: break-word;
    }

    tbody tr td:not(:nth-last-child(-n + 2)) {
      min-width: 0;
      overflow-wrap: anywhere;
      word-break: break-word;
    }

    /* Icon buttons in body: inline-flex + auto margins centers under the header text */
    tbody tr td:nth-last-child(2) button,
    tbody tr td:nth-last-child(1) button {
      display: inline-flex;
      margin-left: auto;
      margin-right: auto;
    }
  }

  .eg-table--narrow-run-favourite.eg-table--narrow-trailing-3 :deep(table) {
    thead tr th:nth-last-child(3),
    tbody tr td:nth-last-child(3) {
      text-align: center !important;
      vertical-align: middle;
      width: 9.5rem;
      padding-top: 0.875rem;
      padding-bottom: 0.875rem;
      padding-left: 0.75rem;
      padding-right: 0.75rem;
      box-sizing: border-box;
    }

    thead tr th:not(:nth-last-child(-n + 3)) {
      min-width: 0;
      text-align: left;
    }

    tbody tr td:not(:nth-last-child(-n + 3)) {
      min-width: 0;
      overflow-wrap: anywhere;
      word-break: break-word;
    }

    thead tr th:nth-last-child(3) button,
    tbody tr td:nth-last-child(3) button {
      display: inline-flex;
      margin-left: auto;
      margin-right: auto;
    }
  }

  .eg-table--narrow-run-favourite.eg-table--narrow-trailing-4 :deep(table) {
    thead tr th:nth-last-child(4),
    tbody tr td:nth-last-child(4) {
      text-align: center !important;
      vertical-align: middle;
      width: 9.5rem;
      padding-top: 0.875rem;
      padding-bottom: 0.875rem;
      padding-left: 0.75rem;
      padding-right: 0.75rem;
      box-sizing: border-box;
    }

    thead tr th:not(:nth-last-child(-n + 4)) {
      min-width: 0;
      text-align: left !important;
    }

    tbody tr td:not(:nth-last-child(-n + 4)) {
      min-width: 0;
      overflow-wrap: anywhere;
      word-break: break-word;
    }

    thead tr th:nth-last-child(4) button,
    tbody tr td:nth-last-child(4) button {
      display: inline-flex;
      margin-left: auto;
      margin-right: auto;
    }
  }
</style>
