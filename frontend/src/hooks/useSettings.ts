import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { settingsApi } from "../api/settingsApi";
import type { AppSettings } from "../api/managementTypes";

export const settingsKeys = { settings: ["settings"] as const, backups: ["backups"] as const, restore: ["restore"] as const };

export const useSettings = () => useQuery({ queryKey: settingsKeys.settings, queryFn: settingsApi.get });

export function useSaveSettings() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (s: AppSettings["scheduled_scan"]) => settingsApi.put(s),
    onSuccess: (data) => qc.setQueryData(settingsKeys.settings, data),
  });
}

export const useBackups = () => useQuery({ queryKey: settingsKeys.backups, queryFn: settingsApi.backups });

export function useBackupNow() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: settingsApi.backup, onSuccess: () => qc.invalidateQueries({ queryKey: settingsKeys.backups }) });
}

export const useStagedRestore = () => useQuery({ queryKey: settingsKeys.restore, queryFn: settingsApi.restoreStatus });

export function useRestoreBackup() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: string) => settingsApi.restore(file),
    onSuccess: () => qc.invalidateQueries({ queryKey: settingsKeys.restore }),
  });
}

export function useCancelRestore() {
  const qc = useQueryClient();
  return useMutation({ mutationFn: settingsApi.cancelRestore, onSuccess: () => qc.invalidateQueries({ queryKey: settingsKeys.restore }) });
}
