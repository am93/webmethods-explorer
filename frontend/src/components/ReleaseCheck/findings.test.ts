import { groupFindings, summaryText } from "./findings";
import { finding, result } from "./testData";

const F = [
  finding("shared_package", "Zeta", "z:a", null),
  finding("depends_on_pool_entity", "Beta", "b:y", ["Pool", "p:x"]),
  finding("shared_entity", "Alpha", "a:a", ["Alpha", "a:a"]),
  finding("depends_on_pool_entity", "Alpha", "a:z", ["Pool", "p:x"]),
  finding("depends_on_pool_entity", "Alpha", "a:b", ["Pool", "p:x"]),
  finding("used_by_pool_package", "Beta", "b:c", ["Other", "o:q"]),
];

test("groups by kind in severity order and sorts rows by package then entity", () => {
  const g = groupFindings(F);
  expect(g.map((x) => x.kind)).toEqual(["shared_entity", "depends_on_pool_entity", "used_by_pool_package", "shared_package"]);
  expect(g[1].findings.map((f) => `${f.package}/${f.entity.qualified_name}`)).toEqual(["Alpha/a:b", "Alpha/a:z", "Beta/b:y"]);
});

test("a package filter keeps findings on either side", () => {
  expect(groupFindings(F, "Pool").flatMap((g) => g.findings).map((f) => f.entity.qualified_name)).toEqual(["a:b", "a:z", "b:y"]);
  expect(groupFindings(F, "Zeta").map((g) => g.kind)).toEqual(["shared_package"]);
  expect(groupFindings(F, "Nope")).toEqual([]);
});

test("summary text counts kinds and affected pool packages", () => {
  // 6 findings: 1 shared entity, 4 dependencies, 1 same package; packages Zeta, Pool, Alpha, Beta, Other (+2 idle pool nodes)
  expect(summaryText(result(F))).toBe("6 conflicts: 1 shared entity, 4 dependencies, 1 same-package entity; 5 of 7 pool packages affected");
  expect(summaryText(result([F[1]]))).toBe("1 conflict: 1 dependency; 2 of 4 pool packages affected");
});
