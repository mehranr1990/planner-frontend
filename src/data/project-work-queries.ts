"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useIsClient } from "@/hooks/use-is-client";
import type { FieldSearchOperator, TaskFieldValue } from "./project-work-domain";
import { useRepositories } from "./provider";

/*
 * React Query hooks over the P04 server data (`projectWork`). Reads are keyed per project and task; every write
 * refreshes only what it changed (and the task lists when it changes the task itself). Nothing is cached in
 * browser storage.
 */

const key = (projectId: string, ...rest: (string | number | null)[]) => ["project-work", projectId, ...rest] as const;

export function useTaskWorkflow(projectId: string, taskId: string) {
  const { projectWork } = useRepositories();
  const hydrated = useIsClient();
  return useQuery({ queryKey: key(projectId, "workflow", taskId), queryFn: () => projectWork.workflowOf(projectId, taskId), enabled: hydrated, retry: false });
}

export function useTaskWorkflowActions(projectId: string, taskId: string) {
  const { projectWork } = useRepositories();
  const client = useQueryClient();
  const refresh = () => {
    void client.invalidateQueries({ queryKey: key(projectId) });
    void client.invalidateQueries({ queryKey: ["project", projectId] });
  };
  return {
    bind: useMutation({ mutationFn: () => projectWork.bindToLatest(projectId, taskId), onSettled: refresh }),
    decide: useMutation({ mutationFn: ({ approvalId, decision }: { approvalId: string; decision: "approve" | "reject" }) => projectWork.decideApproval(projectId, taskId, approvalId, decision), onSettled: refresh }),
  };
}

export function useTaskHistory(projectId: string, taskId: string, enabled = true) {
  const { projectWork } = useRepositories();
  return useQuery({ queryKey: key(projectId, "history", taskId), queryFn: () => projectWork.history(projectId, taskId), enabled, retry: false });
}

export function useTaskActivity(projectId: string, taskId: string, enabled = true) {
  const { projectWork } = useRepositories();
  return useQuery({ queryKey: key(projectId, "activity", taskId), queryFn: () => projectWork.activity(projectId, taskId), enabled, retry: false });
}

export function useTaskFields(projectId: string, taskId: string) {
  const { projectWork } = useRepositories();
  const hydrated = useIsClient();
  const client = useQueryClient();
  const query = useQuery({ queryKey: key(projectId, "fields", taskId), queryFn: () => projectWork.fields(projectId, taskId), enabled: hydrated, retry: false });
  const save = useMutation({
    mutationFn: ({ fieldId, value }: { fieldId: string; value: TaskFieldValue["value"] }) => projectWork.setFieldValue(projectId, taskId, fieldId, value),
    onSuccess: (fresh) => client.setQueryData(key(projectId, "fields", taskId), fresh),
    onSettled: () => void client.invalidateQueries({ queryKey: key(projectId, "history", taskId) }),
  });
  return { query, save };
}

export function useFieldSearch(projectId: string) {
  const { projectWork } = useRepositories();
  return useMutation({ mutationFn: (input: { fieldId: string; operator: FieldSearchOperator; value: string | boolean }) => projectWork.searchByField(projectId, input) });
}

export function useTaskChecklist(projectId: string, taskId: string) {
  const { projectWork } = useRepositories();
  const hydrated = useIsClient();
  const client = useQueryClient();
  const query = useQuery({ queryKey: key(projectId, "checklist", taskId), queryFn: () => projectWork.checklist(projectId, taskId), enabled: hydrated, retry: false });
  const set = (state: Awaited<ReturnType<typeof projectWork.checklist>>) => client.setQueryData(key(projectId, "checklist", taskId), state);
  const settle = () => void client.invalidateQueries({ queryKey: key(projectId, "history", taskId) });
  return {
    query,
    add: useMutation({ mutationFn: (title: string) => projectWork.addChecklistItem(projectId, taskId, title), onSuccess: set, onSettled: settle }),
    update: useMutation({ mutationFn: ({ itemId, patch }: { itemId: string; patch: { title?: string; completed?: boolean } }) => projectWork.updateChecklistItem(projectId, taskId, itemId, patch), onSuccess: set, onSettled: settle }),
    remove: useMutation({ mutationFn: (itemId: string) => projectWork.removeChecklistItem(projectId, taskId, itemId), onSuccess: set, onSettled: settle }),
  };
}

export function useTaskWorkLogs(projectId: string, taskId: string) {
  const { projectWork } = useRepositories();
  const hydrated = useIsClient();
  const client = useQueryClient();
  const query = useQuery({ queryKey: key(projectId, "logs", taskId), queryFn: () => projectWork.workLogs(projectId, taskId), enabled: hydrated, retry: false });
  const set = (logs: Awaited<ReturnType<typeof projectWork.workLogs>>) => client.setQueryData(key(projectId, "logs", taskId), logs);
  const settle = () => void client.invalidateQueries({ queryKey: ["project", projectId] });
  return {
    query,
    add: useMutation({ mutationFn: (input: { startedAt: string; endedAt: string }) => projectWork.addWorkLog(projectId, taskId, input), onSuccess: set, onSettled: settle }),
    void: useMutation({ mutationFn: (logId: string) => projectWork.voidWorkLog(projectId, taskId, logId), onSuccess: set, onSettled: settle }),
  };
}

export function useCommentActions(projectId: string, taskId: string) {
  const { projectWork } = useRepositories();
  const client = useQueryClient();
  const refresh = () => {
    void client.invalidateQueries({ queryKey: ["project", projectId] });
    void client.invalidateQueries({ queryKey: key(projectId, "activity", taskId) });
  };
  return {
    edit: useMutation({ mutationFn: ({ commentId, body }: { commentId: string; body: string }) => projectWork.editComment(projectId, taskId, commentId, body), onSettled: refresh }),
    remove: useMutation({ mutationFn: (commentId: string) => projectWork.deleteComment(projectId, taskId, commentId), onSettled: refresh }),
    history: (commentId: string) => projectWork.commentHistory(projectId, taskId, commentId),
  };
}

export function useLinkGoal(projectId: string) {
  const { projectWork } = useRepositories();
  const client = useQueryClient();
  return useMutation({ mutationFn: ({ goalId, taskId }: { goalId: string; taskId: string }) => projectWork.linkGoal(projectId, goalId, taskId), onSettled: () => void client.invalidateQueries({ queryKey: ["project-goals", projectId] }) });
}

export function useRegisterActions(projectId: string) {
  const { projectWork } = useRepositories();
  const client = useQueryClient();
  const refresh = () => void client.invalidateQueries({ queryKey: ["project", projectId] });
  return {
    create: useMutation({ mutationFn: (input: Parameters<typeof projectWork.createRegisterItem>[1]) => projectWork.createRegisterItem(projectId, input), onSettled: refresh }),
    remove: useMutation({ mutationFn: (itemId: string) => projectWork.deleteRegisterItem(projectId, itemId), onSettled: refresh }),
    addChecklist: useMutation({ mutationFn: ({ itemId, title }: { itemId: string; title: string }) => projectWork.addRegisterChecklistItem(projectId, itemId, title), onSettled: refresh }),
    removeChecklist: useMutation({ mutationFn: ({ itemId, checklistId }: { itemId: string; checklistId: string }) => projectWork.removeRegisterChecklistItem(projectId, itemId, checklistId), onSettled: refresh }),
  };
}

export function useMemberAssignments(projectId: string, enabled = true) {
  const { projectWork } = useRepositories();
  const hydrated = useIsClient();
  const client = useQueryClient();
  const query = useQuery({ queryKey: key(projectId, "assignments"), queryFn: () => projectWork.memberAssignments(projectId), enabled: enabled && hydrated, retry: false });
  const set = (rows: Awaited<ReturnType<typeof projectWork.memberAssignments>>) => client.setQueryData(key(projectId, "assignments"), rows);
  return {
    query,
    assign: useMutation({ mutationFn: (input: Parameters<typeof projectWork.assignMember>[1]) => projectWork.assignMember(projectId, input), onSuccess: set }),
    revoke: useMutation({ mutationFn: (assignmentId: string) => projectWork.revokeMemberAssignment(projectId, assignmentId), onSuccess: set }),
  };
}

export function useProjectAllocations(projectId: string, range: { from: string; to: string }, enabled = true) {
  const { projectWork } = useRepositories();
  const hydrated = useIsClient();
  const client = useQueryClient();
  const allocations = useQuery({ queryKey: key(projectId, "allocations", range.from, range.to), queryFn: () => projectWork.allocations(projectId, range), enabled: enabled && hydrated, retry: false });
  const workload = useQuery({ queryKey: key(projectId, "workload", range.from, range.to), queryFn: () => projectWork.workload(projectId, range), enabled: enabled && hydrated, retry: false });
  const save = useMutation({
    mutationFn: (input: Parameters<typeof projectWork.saveAllocation>[1]) => projectWork.saveAllocation(projectId, input),
    onSettled: () => void client.invalidateQueries({ queryKey: key(projectId) }),
  });
  return { allocations, workload, save };
}

export function useReportSnapshots(projectId: string) {
  const { projectWork } = useRepositories();
  const hydrated = useIsClient();
  const client = useQueryClient();
  const query = useQuery({ queryKey: key(projectId, "snapshots"), queryFn: () => projectWork.snapshots(projectId), enabled: hydrated, retry: false });
  const create = useMutation({ mutationFn: (window: { fromAt: string; toAt: string }) => projectWork.createSnapshot(projectId, window), onSettled: () => void client.invalidateQueries({ queryKey: key(projectId, "snapshots") }) });
  return { query, create };
}

export function useProjectDocuments(projectId: string) {
  const { projectWork } = useRepositories();
  const hydrated = useIsClient();
  const client = useQueryClient();
  const query = useQuery({ queryKey: key(projectId, "documents"), queryFn: () => projectWork.documents(projectId), enabled: hydrated, retry: false });
  const refresh = () => void client.invalidateQueries({ queryKey: key(projectId, "documents") });
  return {
    query,
    create: useMutation({ mutationFn: (input: { title: string; body: string }) => projectWork.createDocument(projectId, input), onSettled: refresh }),
    save: useMutation({ mutationFn: ({ documentId, input, revision }: { documentId: string; input: { title: string; body: string }; revision: number }) => projectWork.saveDocument(projectId, documentId, input, revision), onSettled: refresh }),
    retire: useMutation({ mutationFn: ({ documentId, revision }: { documentId: string; revision: number }) => projectWork.retireDocument(projectId, documentId, revision), onSettled: refresh }),
    versions: (documentId: string) => projectWork.documentVersions(projectId, documentId),
    open: (documentId: string) => projectWork.document(projectId, documentId),
  };
}

export function useProjectHealth(projectId: string) {
  const { projectWork } = useRepositories();
  const hydrated = useIsClient();
  return useQuery({ queryKey: key(projectId, "health"), queryFn: () => projectWork.health(projectId), enabled: hydrated, retry: false });
}

export function useScopeHistory(projectId: string, enabled = true) {
  const { projectWork } = useRepositories();
  return useQuery({ queryKey: key(projectId, "scope-history"), queryFn: () => projectWork.scopeHistory(projectId), enabled, retry: false });
}
