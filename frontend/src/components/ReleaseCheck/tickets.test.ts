import { compareTickets, normalizeTicket, parseTickets } from "./tickets";

test("splits on spaces, commas, semicolons and newlines and upper-cases", () => {
  expect(parseTickets("xyz-1, XYZ-2;ops-3\nAB1-4\t  DEV-5").valid).toEqual(["XYZ-1", "XYZ-2", "OPS-3", "AB1-4", "DEV-5"]);
});

test("drops duplicates in the paste and against the pool", () => {
  const r = parseTickets("XYZ-1 xyz-1 XYZ-2 XYZ-9", ["xyz-9"]);
  expect(r.valid).toEqual(["XYZ-1", "XYZ-2"]);
  expect(r.duplicates).toEqual(["XYZ-1", "XYZ-9"]);
  expect(r.invalid).toEqual([]);
});

test("lists invalid entries once and does not add them", () => {
  const r = parseTickets("XYZ-1 foo 1234 -12 XYZ- XYZ-1234567890123 foo 1YZ-2 XYZ_3");
  expect(r.valid).toEqual(["XYZ-1"]);
  expect(r.invalid).toEqual(["foo", "1234", "-12", "XYZ-", "XYZ-1234567890123", "1YZ-2", "XYZ_3"]);
});

test("accepts every free-form ticket shape the scanner finds (3 letters, 1 to 6 digits)", () => {
  expect(parseTickets("TSK-1 TSK-000001 TSK-123456").valid).toEqual(["TSK-1", "TSK-000001", "TSK-123456"]);
  expect(normalizeTicket("tsk-000001")).toBe("TSK-000001");
  expect(normalizeTicket("TSK-123456")).toBe("TSK-123456");
});

test("blank input gives nothing", () => {
  expect(parseTickets("  \n ,; ")).toEqual({ valid: [], invalid: [], duplicates: [] });
});

test("normalizeTicket trims and validates", () => {
  expect(normalizeTicket("  xyz-1234 ")).toBe("XYZ-1234");
  expect(normalizeTicket("")).toBeNull();
  expect(normalizeTicket("XYZ 1234")).toBeNull();
});

test("compareTickets orders by prefix, then number", () => {
  expect(["XYZ-10", "XYZ-2", "ABC-5", "XYZ-100", "AB1-3"].sort(compareTickets)).toEqual(["AB1-3", "ABC-5", "XYZ-2", "XYZ-10", "XYZ-100"]);
});
