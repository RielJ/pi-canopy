// Fixture: a factory that throws (FR-E3 "unsupported").
export default function unsupported() {
  throw new Error("fixture factory failed");
}
