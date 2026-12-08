import { bad } from "./errors.js";

type InputObject = Record<string, unknown>;

export function object(value: unknown): InputObject {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    bad("Request body must be a JSON object");
  }
  return value as InputObject;
}

export function fields(value: unknown, allowed: readonly string[]): InputObject {
  const data = object(value);
  for (const key of Object.keys(data)) {
    if (!allowed.includes(key)) {
      bad(`Unexpected field: ${key}`);
    }
  }
  return data;
}

export function id(value: unknown, name: string): string {
  if (typeof value !== "string" || !/^[a-z][a-z0-9-]{0,47}$/.test(value)) {
    bad(`${name} must be a lowercase identifier`);
  }
  return value;
}

export function text(value: unknown, name: string, limit = 240): string {
  if (typeof value !== "string") {
    bad(`${name} must be text`);
  }
  const result = value.trim().normalize("NFC");
  if (!result || [...result].length > limit || /[\u0000-\u001f\u007f]/.test(result)) {
    bad(`${name} must have 1–${limit} characters on one line`);
  }
  return result;
}

export function integer(value: unknown, name: string, min: number, max: number): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < min || value > max) {
    bad(`${name} must be an integer in ${min}–${max}`);
  }
  return value;
}

export function version(value: unknown): number {
  return integer(value, "version", 1, 2_000_000_000);
}

export function select<T extends string>(value: unknown, name: string, options: readonly T[]): T {
  if (typeof value !== "string" || !options.includes(value as T)) {
    bad(`${name} must be one of ${options.join(", ")}`);
  }
  return value as T;
}

export function ids(value: unknown, name: string): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > 60) {
    bad(`${name} must contain 1–60 identifiers`);
  }
  const result = value.map((item) => id(item, name));
  if (new Set(result).size !== result.length) {
    bad(`${name} has repeated identifiers`);
  }
  return result;
}

export interface Window {
  start: number;
  end: number;
}

export function instant(value: unknown, name: string): number {
  if (typeof value !== "string" || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(value)) {
    bad(`${name} must be an ISO UTC timestamp`);
  }
  const parsed = Date.parse(value);
  const normalized = value.includes(".") ? value : value.replace("Z", ".000Z");
  if (!Number.isFinite(parsed) || new Date(parsed).toISOString() !== normalized) {
    bad(`${name} is not a calendar timestamp`);
  }
  return parsed;
}

export function window(start: unknown, end: unknown): Window {
  const result = { start: instant(start, "start"), end: instant(end, "end") };
  if (result.start >= result.end || result.end - result.start > 90 * 86_400_000) {
    bad("Time interval must be positive and no longer than 90 days");
  }
  return result;
}

export function overlaps(a: Window, b: Window): boolean {
  return a.start < b.end && b.start < a.end;
}

export function contains(a: Window, b: Window): boolean {
  return a.start <= b.start && a.end >= b.end;
}

export function activeAt(a: Window, at: number): boolean {
  return a.start <= at && at < a.end;
}

export function iso(at: number): string {
  return new Date(at).toISOString();
}

