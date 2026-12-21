export const BITABLE_FIELD_TYPE = {
  Text: 1,
  Number: 2,
  SingleSelect: 3,
  Checkbox: 7,
} as const;

export interface BitableSelectOption {
  id?: string;
  name: string;
  color?: number;
}

export interface BitableFieldItem {
  field_id: string;
  field_name: string;
  type: number;
  property?: {
    options?: BitableSelectOption[];
    [key: string]: unknown;
  } | null;
}

export interface DesiredFieldSpec {
  field_name: string;
  type: number;
  options?: string[];
}

export type MigrationAction =
  | {
      kind: "create_field";
      tableName: string;
      tableId: string;
      field: {
        field_name: string;
        type: number;
        property?: { options: Array<{ name: string }> };
      };
    }
  | {
      kind: "add_select_options";
      tableName: string;
      tableId: string;
      fieldId: string;
      fieldName: string;
      type: number;
      addedOptions: string[];
      mergedOptions: BitableSelectOption[];
    };

export const REQUESTS_DESIRED_FIELDS: readonly DesiredFieldSpec[] = [
  {
    field_name: "type",
    type: BITABLE_FIELD_TYPE.SingleSelect,
    options: ["leave", "remote", "late", "early"],
  },
  { field_name: "time", type: BITABLE_FIELD_TYPE.Text },
  { field_name: "minutes", type: BITABLE_FIELD_TYPE.Number },
];

export const EMPLOYEES_DESIRED_FIELDS: readonly DesiredFieldSpec[] = [
  { field_name: "leave_exempt", type: BITABLE_FIELD_TYPE.Checkbox },
];

export function planTableMigration(
  tableName: string,
  tableId: string,
  existingFields: readonly BitableFieldItem[],
  desiredFields: readonly DesiredFieldSpec[],
): MigrationAction[] {
  const byName = new Map(existingFields.map((f) => [f.field_name, f]));
  const actions: MigrationAction[] = [];

  for (const desired of desiredFields) {
    const existing = byName.get(desired.field_name);
    if (!existing) {
      actions.push({
        kind: "create_field",
        tableName,
        tableId,
        field: {
          field_name: desired.field_name,
          type: desired.type,
          ...(desired.options
            ? { property: { options: desired.options.map((name) => ({ name })) } }
            : {}),
        },
      });
      continue;
    }

    if (
      desired.type === BITABLE_FIELD_TYPE.SingleSelect &&
      desired.options &&
      desired.options.length > 0
    ) {
      if (existing.type !== BITABLE_FIELD_TYPE.SingleSelect) {
        throw new Error(
          `Field "${tableName}.${desired.field_name}" exists with unexpected type ${existing.type} (expected SingleSelect=${BITABLE_FIELD_TYPE.SingleSelect})`,
        );
      }
      const currentOptions = existing.property?.options ?? [];
      const currentNames = new Set(currentOptions.map((o) => o.name));
      const addedOptions = desired.options.filter((name) => !currentNames.has(name));
      if (addedOptions.length > 0) {
        actions.push({
          kind: "add_select_options",
          tableName,
          tableId,
          fieldId: existing.field_id,
          fieldName: existing.field_name,
          type: existing.type,
          addedOptions,
          mergedOptions: [...currentOptions, ...addedOptions.map((name) => ({ name }))],
        });
      }
    }
  }

  return actions;
}
