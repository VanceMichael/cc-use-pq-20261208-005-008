export class DeskError extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message);
    this.name = "DeskError";
  }
}

export function bad(message: string): never {
  throw new DeskError(400, "invalid_input", message);
}

export function missing(kind: string, id: string): never {
  throw new DeskError(404, "not_found", `${kind} ${id} does not exist`);
}

export function conflict(code: string, message: string, details?: unknown): never {
  throw new DeskError(409, code, message, details);
}

export function forbidden(message: string): never {
  throw new DeskError(403, "forbidden", message);
}

export function requireVersion(
  actual: number,
  expected: number,
  resource: string,
): void {
  if (actual !== expected) {
    conflict("stale_version", `${resource} has changed`, { actual, expected });
  }
}

