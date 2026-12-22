import { useQuery } from "@tanstack/react-query";
import { request } from "../../api/http";

/** True only when the server says it can be shut down from this browser. */
export function useCanShutdown(): boolean {
  const info = useQuery({ queryKey: ["application"], queryFn: () => request<{ can_shutdown: boolean }>("GET", "/api/application") });
  return info.data?.can_shutdown === true;
}
