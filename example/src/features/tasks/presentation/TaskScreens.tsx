import { AppFailure, type SessionHandle } from '@react-starter/core';
import {
  ActionButton,
  ActionGroup,
  ActionTile,
  AsyncContent,
  BodyCopy,
  ContentCard,
  NoteInput,
  PageSurface,
  SecondaryAction,
  Section,
  SectionHeading,
  StatusBadge,
} from '@react-starter/ui';
import { useState, type ReactNode } from 'react';
import { failureMessage, Strings } from '../../../l10n/strings';
import type { TaskResource } from '../domain/task';
import { useTask, useTaskList, useTaskRepository } from './taskHooks';

function TaskStatus({ resource }: { readonly resource: TaskResource }) {
  const completed = resource.task?.completed ?? false;
  const label = resource.pending ? Strings.pending : completed ? Strings.completed : Strings.open;
  return <StatusBadge label={label} highlighted={completed} />;
}

export function TaskListScreen({
  session,
  actions,
  openTask,
}: {
  readonly session: SessionHandle;
  readonly actions: ReactNode;
  readonly openTask: (id: string) => void;
}) {
  const repository = useTaskRepository();
  const data = useTaskList(session);
  const refresh = () => void repository?.refreshList().catch(() => {});
  const tasks = data?.tasks.filter((resource) => resource.task) ?? [];
  const listLoading = data ? data.loading || (!data.loaded && !data.failure) : true;
  return (
    <PageSurface title={Strings.tasks}>
      <SectionHeading
        title={Strings.taskHeading}
        eyebrow={Strings.workspace}
        description={Strings.taskSubtitle}
      />
      {actions}
      <SecondaryAction
        label={Strings.refresh}
        onPress={repository && !listLoading ? refresh : undefined}
      />
      <AsyncContent
        loadingLabel={Strings.loading}
        emptyLabel={Strings.empty}
        retryLabel={Strings.retry}
        // Before the first list response arrives, keep the progress indicator up cleanly.
        loading={listLoading}
        errorMessage={data?.failure ? failureMessage(data.failure) : undefined}
        onRetry={refresh}
        content={
          tasks.length === 0 ? null : (
            <Section>
              {tasks.map((resource) => (
                <ActionTile
                  key={resource.task!.id}
                  title={resource.task!.title}
                  highlighted={resource.task!.completed}
                  status={<TaskStatus resource={resource} />}
                  onPress={() => openTask(resource.task!.id)}
                />
              ))}
            </Section>
          )
        }
      />
    </PageSurface>
  );
}

export function TaskDetailScreen({
  session,
  taskId,
  actions,
  rejectNext,
  loseNext,
}: {
  readonly session: SessionHandle;
  readonly taskId: string;
  readonly actions: ReactNode;
  /** Optional demo controls; omitted in a real app. */
  readonly rejectNext?: () => void;
  readonly loseNext?: () => void;
}) {
  const repository = useTaskRepository();
  const data = useTask(session, taskId);
  const refresh = () => void repository?.refresh(taskId).catch(() => {});
  const detailLoading = data ? data.loading || (!data.task && !data.readFailure) : true;

  async function submit(note: string) {
    if (!repository || !session.isActive || !data) return;
    try {
      if (data.needsRetry) await repository.retryCompletion(taskId);
      else await repository.complete(taskId, note);
    } catch (error) {
      // Repository state owns recovery; the form retains its draft.
      if (!(error instanceof AppFailure)) throw error;
    }
  }

  return (
    <PageSurface title={Strings.taskDetail}>
      {actions}
      <SecondaryAction
        label={Strings.refresh}
        onPress={repository && !detailLoading ? refresh : undefined}
      />
      <AsyncContent
        loadingLabel={Strings.detailLoading}
        emptyLabel={Strings.detailEmpty}
        retryLabel={Strings.retry}
        loading={detailLoading}
        errorMessage={data?.readFailure ? failureMessage(data.readFailure) : undefined}
        onRetry={refresh}
        content={
          data?.task ? (
            <TaskForm
              key={taskId}
              resource={data}
              submit={submit}
              rejectNext={rejectNext}
              loseNext={loseNext}
            />
          ) : null
        }
      />
    </PageSurface>
  );
}

function TaskForm({
  resource,
  submit,
  rejectNext,
  loseNext,
}: {
  readonly resource: TaskResource;
  readonly submit: (note: string) => Promise<void>;
  readonly rejectNext?: (() => void) | undefined;
  readonly loseNext?: (() => void) | undefined;
}) {
  // The draft is local to this screen instance and keyed per task/session so switching tasks or
  // accounts can never leak unsent text.
  const [note, setNote] = useState('');
  const task = resource.task!;
  const locked = resource.pending || resource.needsRetry;
  const displayedNote = locked ? (resource.pendingNote ?? note) : note;
  const settled = task.completed && !resource.pending && !resource.needsRetry;
  const canSubmit = displayedNote.trim() !== '' || resource.needsRetry;
  return (
    <Section>
      <TaskStatus resource={resource} />
      <SectionHeading title={task.title} />
      {settled ? (
        <>
          <ContentCard>
            <BodyCopy>{task.note}</BodyCopy>
          </ContentCard>
          {resource.failure && (
            <BodyCopy tone="error" live>
              {failureMessage(resource.failure)}
            </BodyCopy>
          )}
        </>
      ) : (
        <>
          <NoteInput
            value={displayedNote}
            onChange={setNote}
            label={Strings.note}
            hint={Strings.noteHint}
            readOnly={locked}
            errorMessage={resource.failure ? failureMessage(resource.failure) : undefined}
          />
          <ActionButton
            label={resource.needsRetry ? Strings.retryCompletion : Strings.complete}
            pendingLabel={Strings.saving}
            pending={resource.pending}
            onPress={canSubmit ? () => void submit(displayedNote) : undefined}
          />
          {(rejectNext || loseNext) && (
            <>
              <BodyCopy>{Strings.simulations}</BodyCopy>
              <ActionGroup>
                {rejectNext && (
                  <SecondaryAction
                    label={Strings.rejectNext}
                    onPress={resource.pending ? undefined : rejectNext}
                  />
                )}
                {loseNext && (
                  <SecondaryAction
                    label={Strings.loseNext}
                    onPress={resource.pending ? undefined : loseNext}
                  />
                )}
              </ActionGroup>
            </>
          )}
        </>
      )}
    </Section>
  );
}
