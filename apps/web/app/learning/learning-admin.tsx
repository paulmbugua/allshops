"use client";

import { useEffect, useState } from "react";
import { api } from "../lib/api";
import type { Attempt, Material, Question } from "./page";

type QuizQuestion = Question & { correct: number };
type Draft = {
  title: string;
  description: string;
  materials: Material[];
  questions: QuizQuestion[];
  passPercent: number;
};
type Course = {
  id: string;
  title: string;
  description: string;
  publishedAt: string | null;
  updatedAt: string;
};
type Class = Course &
  Draft & {
    assignments: {
      id: string;
      user: { id: string; name: string };
      readLessons: number[];
      dueAt: string | null;
      completedAt: string | null;
      attempts: Attempt[];
    }[];
  };
type Catalog = {
  courses: (Course & { _count: { assignments: number } })[];
  staff: {
    user: { id: string; name: string };
    branch: { name: string } | null;
  }[];
};
const blankMaterial = () => ({ title: "", text: "", url: "" });
const blankQuestion = () => ({ prompt: "", options: ["", ""], correct: 0 });
const newDraft = (): Draft => ({
  title: "",
  description: "",
  materials: [blankMaterial()],
  questions: [blankQuestion()],
  passPercent: 80,
});
const errorText = (error: unknown) =>
  error instanceof Error ? error.message : "Unable to save training.";
const replaceAt = <T,>(items: T[], index: number, next: T) =>
  items.map((item, current) => (current === index ? next : item));
const localDate = (date: string) =>
  new Intl.DateTimeFormat("en-KE", {
    dateStyle: "medium",
    timeZone: "Africa/Nairobi",
  }).format(new Date(date));

export function LearningAdmin({ path }: { path: string }) {
  const admin = `${path}/admin`;
  const [catalog, setCatalog] = useState<Catalog>();
  const [selected, setSelected] = useState("");
  const [course, setCourse] = useState<Class>();
  const [search, setSearch] = useState("");
  const [revision, setRevision] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    const timer = window.setTimeout(() => {
      void api<Catalog>(`${admin}?${new URLSearchParams({ search })}`, {
        signal: abort.signal,
        cache: "no-store",
      })
        .then((data) => {
          if (!abort.signal.aborted) setCatalog(data);
        })
        .catch((cause) => {
          if (!abort.signal.aborted) setError(errorText(cause));
        });
    }, 200);
    return () => {
      window.clearTimeout(timer);
      abort.abort();
    };
  }, [admin, search, revision]);
  useEffect(() => {
    if (!selected) return;
    const abort = new AbortController();
    void api<Class>(`${admin}/courses/${selected}`, {
      signal: abort.signal,
      cache: "no-store",
    })
      .then((data) => {
        if (!abort.signal.aborted) setCourse(data);
      })
      .catch((cause) => {
        if (!abort.signal.aborted) setError(errorText(cause));
      });
    return () => abort.abort();
  }, [admin, selected, revision]);
  async function run<T>(work: () => Promise<T>, done: (value: T) => string) {
    if (busy) return;
    setBusy(true);
    setError("");
    setNotice("");
    try {
      setNotice(done(await work()));
      setRevision((value) => value + 1);
    } catch (cause) {
      setError(errorText(cause));
    } finally {
      setBusy(false);
    }
  }
  const current = course?.id === selected ? course : undefined;
  return (
    <div className="learning-grid">
      <section className="card">
        <h3>Training catalogue</h3>
        <button
          className="secondary"
          type="button"
          disabled={busy}
          onClick={() => {
            setSelected("");
            setNotice("");
            setError("");
          }}
        >
          New course
        </button>
        <div className="learning-list">
          {catalog?.courses.map((row) => (
            <button
              type="button"
              className="secondary"
              key={row.id}
              disabled={busy}
              aria-pressed={selected === row.id}
              onClick={() => {
                setSelected(row.id);
                setNotice("");
                setError("");
              }}
            >
              <strong>{row.title}</strong>
              <small>
                {row.publishedAt
                  ? `Published · ${row._count.assignments} assigned`
                  : "Draft"}
              </small>
            </button>
          ))}
        </div>
      </section>
      <section className="card">
        {error && (
          <p className="error" role="alert">
            {error}
          </p>
        )}
        {notice && (
          <p className="learning-success" role="status">
            {notice}
          </p>
        )}
        {selected && !current && !error && <p role="status">Loading course…</p>}
        {(!selected || (current && !current.publishedAt)) && (
          <CourseEditor
            key={current?.updatedAt ?? "new"}
            initial={current}
            busy={busy}
            onSave={(draft, publish) => {
              if (!current) {
                void run(
                  () =>
                    api<{ id: string }>(`${admin}/courses`, {
                      method: "POST",
                      body: JSON.stringify(draft),
                    }),
                  ({ id }) => {
                    setSelected(id);
                    return "Draft created.";
                  },
                );
              } else {
                void run(
                  () =>
                    api(`${admin}/courses/${current.id}`, {
                      method: "PATCH",
                      body: JSON.stringify({
                        ...draft,
                        expectedUpdatedAt: current.updatedAt,
                        publish,
                      }),
                    }),
                  () =>
                    publish
                      ? "Course published. Choose staff to assign it."
                      : "Draft updated.",
                );
              }
            }}
          />
        )}
        {current?.publishedAt && (
          <>
            <h3>{current.title}</h3>
            <p>{current.description}</p>
            <p>
              {current.materials.length} lessons · {current.questions.length}{" "}
              quiz questions · {current.passPercent}% pass mark
            </p>
            <AssignmentPicker
              key={current.id}
              course={current}
              catalog={catalog}
              search={search}
              onSearch={setSearch}
              busy={busy}
              onAssign={(userIds, dueDate) =>
                void run(
                  () =>
                    api<{ added: number }>(
                      `${admin}/courses/${current.id}/assign`,
                      {
                        method: "POST",
                        body: JSON.stringify({ userIds, dueDate }),
                      },
                    ),
                  ({ added }) => `Assigned to ${added} staff.`,
                )
              }
            />
            <h4>Completion</h4>
            <p>
              {current.assignments.filter((row) => row.completedAt).length} of{" "}
              {current.assignments.length} staff completed
            </p>
            {current.assignments.map((row) => (
              <article className="learning-material" key={row.id}>
                <strong>{row.user.name}</strong>
                <div>
                  {row.completedAt
                    ? `Completed ${localDate(row.completedAt)}`
                    : row.dueAt && Date.parse(row.dueAt) < Date.now()
                      ? "Overdue"
                      : row.readLessons.length || row.attempts.length
                        ? "In progress"
                        : "Assigned"}{" "}
                  · {row.readLessons.length}/{current.materials.length} lessons
                </div>
                {row.dueAt && <div>Due {localDate(row.dueAt)}</div>}
                {row.attempts[0] && (
                  <div>
                    Latest quiz {row.attempts[0].score}% ·{" "}
                    {row.attempts[0].passed
                      ? "Passed"
                      : "Needs another attempt"}
                  </div>
                )}
              </article>
            ))}
          </>
        )}
      </section>
    </div>
  );
}

function AssignmentPicker({
  course,
  catalog,
  search,
  onSearch,
  busy,
  onAssign,
}: {
  course: Class;
  catalog?: Catalog;
  search: string;
  onSearch: (value: string) => void;
  busy: boolean;
  onAssign: (ids: string[], due: string | null) => void;
}) {
  const [assigned, setAssigned] = useState<string[]>([]);
  const known = new Set(course.assignments.map((row) => row.user.id));
  const pending = assigned.filter((id) => !known.has(id));
  const staff = catalog?.staff.filter((row) => !known.has(row.user.id)) ?? [];
  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        if (pending.length)
          onAssign(
            pending,
            String(new FormData(event.currentTarget).get("due") || "") || null,
          );
      }}
    >
      <fieldset className="form" disabled={busy}>
        <legend>Assign training</legend>
        <label>
          Find staff{" "}
          <input
            type="search"
            value={search}
            maxLength={90}
            onChange={(event) => onSearch(event.target.value)}
          />
        </label>
        {!staff.length && <p>No matching unassigned staff.</p>}
        {staff.map(({ user, branch }) => (
          <label key={user.id} className="learning-choice">
            <input
              type="checkbox"
              checked={pending.includes(user.id)}
              disabled={pending.length >= 100 && !pending.includes(user.id)}
              onChange={(event) =>
                setAssigned(
                  event.target.checked
                    ? [...pending, user.id]
                    : pending.filter((id) => id !== user.id),
                )
              }
            />
            {user.name}
            {branch ? ` · ${branch.name}` : ""}
          </label>
        ))}
        <label>
          Due date (optional) <input type="date" name="due" />
        </label>
        <button type="submit" disabled={!pending.length}>
          Assign to {pending.length} selected
        </button>
      </fieldset>
    </form>
  );
}

function CourseEditor({
  initial,
  busy,
  onSave,
}: {
  initial?: Class;
  busy: boolean;
  onSave: (draft: Draft, publish: boolean) => void;
}) {
  const [draft, setDraft] = useState<Draft>(() => initial ?? newDraft());
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) =>
    setDraft((current) => ({ ...current, [key]: value }));
  return (
    <form
      className="form"
      onSubmit={(event) => {
        event.preventDefault();
        const publish =
          (event.nativeEvent as SubmitEvent).submitter?.getAttribute(
            "value",
          ) === "publish";
        if (
          publish &&
          !window.confirm(
            "Publish this version for staff? Published lessons and quiz answers are locked.",
          )
        )
          return;
        const { title, description, materials, questions, passPercent } = draft;
        onSave(
          {
            title,
            description,
            questions,
            passPercent,
            materials: materials.map((row) => ({
              ...row,
              url: row.url?.trim() || undefined,
            })),
          },
          publish,
        );
      }}
    >
      <h3>{initial ? "Edit course" : "Create course"}</h3>
      <fieldset className="form" disabled={busy}>
        <legend>Course details</legend>
        <label>
          Title{" "}
          <input
            required
            minLength={2}
            maxLength={160}
            value={draft.title}
            onChange={(event) => set("title", event.target.value)}
          />
        </label>
        <label>
          Description{" "}
          <textarea
            maxLength={1500}
            value={draft.description}
            onChange={(event) => set("description", event.target.value)}
          />
        </label>
        <label>
          Quiz pass mark (%){" "}
          <input
            type="number"
            required
            min={1}
            max={100}
            value={draft.passPercent}
            onChange={(event) => set("passPercent", Number(event.target.value))}
          />
        </label>
      </fieldset>
      <fieldset className="form" disabled={busy}>
        <legend>Lessons and materials</legend>
        {draft.materials.map((row, index) => {
          const update = (next: Partial<Material>) =>
            set(
              "materials",
              replaceAt(draft.materials, index, { ...row, ...next }),
            );
          return (
            <section className="learning-material form" key={index}>
              <label>
                Lesson {index + 1} title{" "}
                <input
                  value={row.title}
                  required
                  minLength={2}
                  maxLength={160}
                  onChange={(event) => update({ title: event.target.value })}
                />
              </label>
              <label>
                Lesson notes{" "}
                <textarea
                  required={!row.url}
                  value={row.text}
                  maxLength={10000}
                  onChange={(event) => update({ text: event.target.value })}
                />
              </label>
              <label>
                Material link (PDF, video or document){" "}
                <input
                  type="url"
                  required={!row.text}
                  pattern="https://.+"
                  value={row.url ?? ""}
                  maxLength={2048}
                  onChange={(event) => update({ url: event.target.value })}
                />
              </label>
              {draft.materials.length > 1 && (
                <button
                  className="secondary"
                  type="button"
                  onClick={() =>
                    set(
                      "materials",
                      draft.materials.filter(
                        (_, position) => position !== index,
                      ),
                    )
                  }
                >
                  Remove lesson
                </button>
              )}
            </section>
          );
        })}
        <button
          className="secondary"
          type="button"
          disabled={draft.materials.length >= 20}
          onClick={() =>
            set("materials", [...draft.materials, blankMaterial()])
          }
        >
          Add lesson
        </button>
      </fieldset>
      <fieldset className="form" disabled={busy}>
        <legend>Knowledge check</legend>
        {draft.questions.map((question, index) => {
          const update = (next: Partial<QuizQuestion>) =>
            set(
              "questions",
              replaceAt(draft.questions, index, { ...question, ...next }),
            );
          return (
            <section className="learning-material form" key={index}>
              <label>
                Question {index + 1}{" "}
                <textarea
                  required
                  minLength={3}
                  maxLength={500}
                  value={question.prompt}
                  onChange={(event) => update({ prompt: event.target.value })}
                />
              </label>
              {question.options.map((choice, option) => (
                <label key={option}>
                  Answer {option + 1}{" "}
                  <input
                    required
                    maxLength={220}
                    value={choice}
                    onChange={(event) =>
                      update({
                        options: replaceAt(
                          question.options,
                          option,
                          event.target.value,
                        ),
                      })
                    }
                  />
                </label>
              ))}
              <div className="actions">
                <button
                  className="secondary"
                  type="button"
                  disabled={question.options.length >= 5}
                  onClick={() => update({ options: [...question.options, ""] })}
                >
                  Add answer option
                </button>
                <button
                  className="secondary"
                  type="button"
                  disabled={question.options.length <= 2}
                  onClick={() =>
                    update({
                      options: question.options.slice(0, -1),
                      correct: Math.min(
                        question.correct,
                        question.options.length - 2,
                      ),
                    })
                  }
                >
                  Remove last option
                </button>
              </div>
              <label>
                Correct answer{" "}
                <select
                  value={question.correct}
                  onChange={(event) =>
                    update({ correct: Number(event.target.value) })
                  }
                >
                  {question.options.map((_, option) => (
                    <option key={option} value={option}>
                      Answer {option + 1}
                    </option>
                  ))}
                </select>
              </label>
              {draft.questions.length > 1 && (
                <button
                  className="secondary"
                  type="button"
                  onClick={() =>
                    set(
                      "questions",
                      draft.questions.filter(
                        (_, position) => position !== index,
                      ),
                    )
                  }
                >
                  Remove question
                </button>
              )}
            </section>
          );
        })}
        <button
          className="secondary"
          type="button"
          disabled={draft.questions.length >= 30}
          onClick={() =>
            set("questions", [...draft.questions, blankQuestion()])
          }
        >
          Add question
        </button>
      </fieldset>
      <div className="actions">
        <button type="submit" disabled={busy}>
          Save draft
        </button>
        {initial && (
          <button type="submit" disabled={busy} value="publish">
            Publish course
          </button>
        )}
      </div>
    </form>
  );
}
