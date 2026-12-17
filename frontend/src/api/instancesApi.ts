import { enc, request } from "./http";
import type { InstanceIn, InstanceOut, TestResult } from "./managementTypes";

export const instancesApi = {
  list: () => request<InstanceOut[]>("GET", "/api/instances"),
  create: (body: InstanceIn) => request<InstanceOut>("POST", "/api/instances", body),
  update: (id: string, body: InstanceIn) => request<InstanceOut>("PUT", `/api/instances/${enc(id)}`, body),
  remove: (id: string) => request<void>("DELETE", `/api/instances/${enc(id)}`),
  diagnostics: (id: string) => request<Record<string, unknown>>("POST", `/api/instances/${enc(id)}/diagnostics`),
  test: (id: string) => request<TestResult>("POST", `/api/instances/${enc(id)}/test`),
};
