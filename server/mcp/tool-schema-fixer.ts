/**
 * Clean and fix tool call arguments to match the expected JSON Schema.
 *
 * LS-generated tool arguments often have type mismatches:
 * - numeric values as strings ("123" → 123)
 * - boolean values as strings ("true" → true)
 * - anyOf/oneOf schema selection via key-count heuristic
 * - unknown properties removed
 */
export function cleanAndFixArguments(
  args: Record<string, unknown>,
  schema: Record<string, unknown>,
): Record<string, unknown> {
  if (typeof args !== 'object' || args === null) return {};
  if (typeof schema !== 'object' || schema === null) return { ...args };

  const properties = extractProperties(schema);
  if (!properties) return { ...args };

  const cleaned: Record<string, unknown> = {};

  for (const [key, value] of Object.entries(args)) {
    const propSchema = (properties as Record<string, unknown>)[key];
    if (!propSchema) continue; // Remove unknown properties

    cleaned[key] = fixValue(value, propSchema as Record<string, unknown>);
  }

  return cleaned;
}

function extractProperties(schema: Record<string, unknown>): Record<string, unknown> | null {
  // Direct properties
  if (schema.properties && typeof schema.properties === 'object') {
    return schema.properties as Record<string, unknown>;
  }

  // Handle anyOf/oneOf — pick the schema with the most matching keys
  const alternatives = (schema.anyOf ?? schema.oneOf) as Array<Record<string, unknown>> | undefined;
  if (alternatives && Array.isArray(alternatives)) {
    let best: Record<string, unknown> | null = null;
    let bestScore = -1;

    for (const alt of alternatives) {
      const props = extractProperties(alt);
      if (props) {
        const score = countMatchingKeys(props);
        if (score > bestScore) {
          bestScore = score;
          best = props;
        }
      }
    }

    return best;
  }

  return null;
}

function countMatchingKeys(_props: Record<string, unknown>): number {
  return Object.keys(_props).length;
}

function fixValue(value: unknown, schema: Record<string, unknown>): unknown {
  const schemaType = schema.type as string | undefined;

  if (schemaType === 'number' || schemaType === 'integer') {
    if (typeof value === 'string') {
      const num = Number(value);
      if (!Number.isNaN(num)) return num;
    }
  }

  if (schemaType === 'boolean') {
    if (typeof value === 'string') {
      return value === 'true' || value === '1';
    }
    if (typeof value === 'number') {
      return value !== 0;
    }
  }

  if (schemaType === 'array' && Array.isArray(value)) {
    const itemsSchema = schema.items as Record<string, unknown> | undefined;
    if (itemsSchema) {
      return value.map((item) => fixValue(item, itemsSchema));
    }
  }

  if (schemaType === 'object' && typeof value === 'object' && value !== null && !Array.isArray(value)) {
    return cleanAndFixArguments(value as Record<string, unknown>, schema);
  }

  return value;
}
