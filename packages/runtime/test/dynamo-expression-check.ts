const EXPRESSIONS = [
  "UpdateExpression",
  "ConditionExpression",
  "KeyConditionExpression",
  "FilterExpression",
  "ProjectionExpression",
];

type Input = Record<string, unknown>;

function checkOperation(input: Input): void {
  const text = EXPRESSIONS.map((name) => input[name])
    .filter((value): value is string => typeof value === "string")
    .join(" ");
  for (const [field, pattern] of [
    ["ExpressionAttributeValues", /:[A-Za-z0-9_]+/g],
    ["ExpressionAttributeNames", /#[A-Za-z0-9_]+/g],
  ] as const) {
    const declared = input[field] as Input | undefined;
    const tokens = Object.keys(declared ?? {});
    const referenced = text.match(pattern) ?? [];
    const unused = tokens.filter((token) => !referenced.includes(token));
    const missing = referenced.filter((token) => !tokens.includes(token));
    if (declared && !tokens.length)
      throw validation(`${field} must not be empty`);
    if (unused.length)
      throw validation(
        `Value provided in ${field} unused in expressions: keys: {${unused.join(", ")}}`,
      );
    if (missing.length)
      throw validation(`${field} is missing: ${missing.join(", ")}`);
  }
}

const validation = (message: string) =>
  Object.assign(new Error(message), { name: "ValidationException" });

/**
 * DynamoDB's request validation, which recording mocks otherwise hide. Unused or undefined
 * expression tokens are rejected by the real service before any condition is evaluated.
 */
export function assertDynamoExpressions(input: Input): void {
  checkOperation(input);
  for (const item of (input.TransactItems ?? []) as Array<
    Record<string, Input>
  >)
    for (const operation of Object.values(item)) checkOperation(operation);
}
