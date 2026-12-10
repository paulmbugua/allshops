"use client";

import { useEffect, useState } from "react";
import { AppShell } from "../components/app-shell";
import { usePermissions } from "../components/permission-context";
import { api, selectedOrganization } from "../lib/api";
import { idempotencyKey } from "../lib/catalogue";
import { LearningAdmin } from "./learning-admin";
import "./learning.css";

export type Material = { title: string; text: string; url?: string };
export type Question = { prompt: string; options: string[] };
export type Attempt = {
  id: string;
  score: number;
  passed: boolean;
  createdAt: string;
};
type Summary = {
  id: string;
  title: string;
  description: string;
  lessonCount: number;
  readLessons: number[];
  dueAt: string | null;
  completedAt: string | null;
};
type Assignment = Summary & {
  materials: Material[];
  questions: Question[];
  passPercent: number;
  attempts: Attempt[];
};
const learningError = (cause: unknown) =>
  cause instanceof Error ? cause.message : "The training request failed.";
const learningDate = (value: string) =>
  new Intl.DateTimeFormat("en-KE", {
    dateStyle: "medium",
    timeZone: "Africa/Nairobi",
  }).format(new Date(value));

export default function LearningPage() {
  return (
    <AppShell title="Learning">
      <Workspace />
    </AppShell>
  );
}

function Workspace() {
  const organization = selectedOrganization();
  const path = `/organizations/${organization}/learning`;
  const { can, any } = usePermissions();
  const canManageTraining =
    can("staff.update") && any("learning.manage", "organization.update");
  const [admin, setAdmin] = useState(false);
  return (
    <div className="learning-workspace">
      <header className="card learning-header">
        <h2>Team learning</h2>
        <nav className="actions" aria-label="Learning views">
          <button
            type="button"
            className="secondary"
            aria-pressed={!admin}
            onClick={() => setAdmin(false)}
          >
            My training
          </button>
          {canManageTraining && (
            <button
              type="button"
              className="secondary"
              aria-pressed={admin}
              onClick={() => setAdmin(true)}
            >
              Manage training
            </button>
          )}
        </nav>
      </header>
      {organization &&
        (admin && canManageTraining ? (
          <LearningAdmin key={path} path={path} />
        ) : (
          <Learner key={path} path={path} />
        ))}
    </div>
  );
}

function Learner({ path }: { path: string }) {
  const [items, setItems] = useState<Summary[]>();
  const [selected, setSelected] = useState("");
  const [error, setError] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    void api<Summary[]>(`${path}/my`, {
      signal: abort.signal,
      cache: "no-store",
    })
      .then((data) => {
        if (!abort.signal.aborted) setItems(data);
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(learningError(cause));
      });
    return () => abort.abort();
  }, [path]);
  return (
    <div className="learning-grid">
      <section className="card">
        <h3>Assigned courses</h3>
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {!items && !error && <p role="status">Loading training…</p>}
        {!items?.length && items && <p>You have no assigned training yet.</p>}
        <div className="learning-list">
          {items?.map((item) => (
            <button
              className="secondary"
              type="button"
              key={item.id}
              aria-pressed={selected === item.id}
              onClick={() => setSelected(item.id)}
            >
              <strong>{item.title}</strong>
              <small>
                {item.completedAt
                  ? "Completed"
                  : `${item.readLessons.length} of ${item.lessonCount} lessons`}
                {item.dueAt ? ` · Due ${learningDate(item.dueAt)}` : ""}
              </small>
            </button>
          ))}
        </div>
      </section>
      {selected && (
        <CourseStudy
          key={selected}
          path={`${path}/my/${selected}`}
          onProgress={(progress) =>
            setItems((current) =>
              current?.map((row) =>
                row.id === selected ? { ...row, ...progress } : row,
              ),
            )
          }
        />
      )}
    </div>
  );
}

function CourseStudy({
  path,
  onProgress,
}: {
  path: string;
  onProgress: (patch: Partial<Summary>) => void;
}) {
  const [assignment, setAssignment] = useState<Assignment>();
  const [lesson, setLesson] = useState(0);
  const [answers, setAnswers] = useState<Record<number, number>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [attempt, setAttempt] = useState<{ answers: string; key: string }>();
  const [result, setResult] = useState<{ score: number; passed: boolean }>();
  useEffect(() => {
    const abort = new AbortController();
    void api<Assignment>(path, { signal: abort.signal, cache: "no-store" })
      .then((data) => {
        if (abort.signal.aborted) return;
        setAssignment(data);
        const unread = data.materials.findIndex(
          (_, index) => !data.readLessons.includes(index),
        );
        setLesson(unread === -1 ? 0 : unread);
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(learningError(cause));
      });
    return () => abort.abort();
  }, [path]);
  async function run(task: () => Promise<void>) {
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await task();
    } catch (cause) {
      setError(learningError(cause));
    } finally {
      setBusy(false);
    }
  }
  const material = assignment?.materials[lesson];
  return (
    <section className="card">
      {error && (
        <p role="alert" className="error">
          {error}
        </p>
      )}
      {!assignment && !error && <p role="status">Loading course…</p>}
      {assignment && material && (
        <>
          <h3>{assignment.title}</h3>
          {assignment.description && <p>{assignment.description}</p>}
          <label>
            Lesson
            <select
              value={lesson}
              disabled={busy}
              onChange={(event) => setLesson(Number(event.target.value))}
            >
              {assignment.materials.map((item, index) => (
                <option key={index} value={index}>
                  {item.title}
                  {assignment.readLessons.includes(index) ? " (completed)" : ""}
                </option>
              ))}
            </select>
          </label>
          <article className="learning-material">
            <h4>{material.title}</h4>
            {material.text && <p>{material.text}</p>}
            {material.url && (
              <a href={material.url} target="_blank" rel="noopener noreferrer">
                Open lesson material
              </a>
            )}
          </article>
          {!assignment.readLessons.includes(lesson) && (
            <button
              type="button"
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const updated = await api<{ readLessons: number[] }>(
                    `${path}/read`,
                    { method: "POST", body: JSON.stringify({ lesson }) },
                  );
                  setAssignment(
                    (current) => current && { ...current, ...updated },
                  );
                  onProgress(updated);
                  const next = assignment.materials.findIndex(
                    (_, index) => !updated.readLessons.includes(index),
                  );
                  if (next !== -1) setLesson(next);
                })
              }
            >
              Mark lesson complete
            </button>
          )}
          <h4>Knowledge check</h4>
          {assignment.completedAt ? (
            <p className="learning-success" role="status">
              Completed on {learningDate(assignment.completedAt)}
              {result ? ` · ${result.score}%` : ""}
            </p>
          ) : assignment.readLessons.length < assignment.materials.length ? (
            <p>Complete all lessons to unlock the quiz.</p>
          ) : (
            <form
              className="form"
              onSubmit={(event) => {
                event.preventDefault();
                const values = assignment.questions.map(
                  (_, index) => answers[index],
                );
                const signature = JSON.stringify(values);
                const key =
                  attempt?.answers === signature
                    ? attempt.key
                    : idempotencyKey();
                setAttempt({ answers: signature, key });
                void run(async () => {
                  const graded = await api<{
                    score: number;
                    passed: boolean;
                    completedAt: string | null;
                  }>(`${path}/attempts`, {
                    method: "POST",
                    body: JSON.stringify({ attemptKey: key, answers: values }),
                  });
                  setResult(graded);
                  setAttempt(undefined);
                  setAnswers({});
                  setAssignment(
                    (current) =>
                      current && {
                        ...current,
                        completedAt: graded.completedAt,
                      },
                  );
                  onProgress({ completedAt: graded.completedAt });
                });
              }}
            >
              <p>Pass mark {assignment.passPercent}%</p>
              {result && (
                <p role="status">
                  You scored {result.score}%. Review the lessons and try again.
                </p>
              )}
              {assignment.questions.map((question, index) => (
                <fieldset className="form" key={index} disabled={busy}>
                  <legend>{question.prompt}</legend>
                  {question.options.map((option, choice) => (
                    <label className="learning-choice" key={choice}>
                      <input
                        type="radio"
                        required
                        name={`question-${index}`}
                        checked={answers[index] === choice}
                        onChange={() =>
                          setAnswers((current) => ({
                            ...current,
                            [index]: choice,
                          }))
                        }
                      />
                      {option}
                    </label>
                  ))}
                </fieldset>
              ))}
              <button type="submit" disabled={busy}>
                Submit answers
              </button>
            </form>
          )}
          {!!assignment.attempts.length && (
            <details>
              <summary>Previous quiz attempts</summary>
              {assignment.attempts.map((row) => (
                <p key={row.id}>
                  {learningDate(row.createdAt)} · {row.score}% ·{" "}
                  {row.passed ? "Passed" : "Try again"}
                </p>
              ))}
            </details>
          )}
        </>
      )}
    </section>
  );
}
