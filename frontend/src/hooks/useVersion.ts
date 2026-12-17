import { useQuery } from "@tanstack/react-query";
import { api } from "../api/client";

export const useVersion = () => useQuery({ queryKey: ["version"], queryFn: api.version });
