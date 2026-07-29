# Phase 4, Step 1 — Application Tracking (manual walkthrough)

Goal: mark a job **interested / applied / rejected / hidden**, with an
optional note, from the `JobDetail` view — and see that status reflected
back in the list. This is the first *write* path in the whole app (every
endpoint and query so far has been read-only `GET`), so it's also where
TanStack Query's mutation story — `useMutation`, cache invalidation, and
optimistic updates — actually comes into play. That's the specific "Teaches"
line `docs/PLAN.md` calls out for this phase.

Good news on scope: the `job_status` table already exists. It was created
back in Phase 1's initial Alembic migration (`backend/app/models.py`'s
`JobStatus` class, migration `ca66826bbdde_...`). **No new migration this
round** — this is purely new API endpoints plus the frontend to drive them.

---

## Part A — Backend

### 1. Wire up the ORM relationship

Open `backend/app/models.py`. `JobStatus` already has a one-directional
relationship to `Job`:

```python
job: Mapped["Job"] = relationship()
```

but `Job` has no way to reach its own status back. Fix that — change the
`JobStatus.job` line to:

```python
job: Mapped["Job"] = relationship(back_populates="status")
```

and add a new attribute to the `Job` class (anywhere after the existing
columns, before `__table_args__` is fine):

```python
status: Mapped["JobStatus | None"] = relationship(back_populates="job", uselist=False)
```

**Why `back_populates` on both sides, not just one.** A one-directional
`relationship()` (what `JobStatus.job` already had) lets you go
`some_status.job` but gives you no way to go the other direction,
`some_job.status`. `back_populates` links the two into a matched pair, so
SQLAlchemy keeps both sides in sync from either end.

**Why `uselist=False`.** By default SQLAlchemy assumes a relationship
returns a *list* (the common case: one company has many jobs). Here it's
the opposite — `job_status.job_id` has a `unique=True` constraint, so it's
truly one-to-one. `uselist=False` tells SQLAlchemy to hand back a single
`JobStatus | None` instead of a list.

No migration needed for this step — you're only adding a Python-level ORM
relationship, not a database column. The foreign key it's built on
(`job_status.job_id`) already exists.

### 2. Add schemas

Open `backend/app/schemas.py`. Add, above `JobOut`:

```python
from typing import Literal

JobState = Literal["interested", "applied", "rejected", "hidden"]


class JobStatusOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    job_id: int
    state: JobState
    notes: str | None
    updated_at: datetime


class JobStatusIn(BaseModel):
    state: JobState
    notes: str | None = None
```

Then add one field to `JobOut`:

```python
class JobOut(BaseModel):
    model_config = ConfigDict(from_attributes=True)

    id: int
    ...
    first_seen_at: datetime
    status: JobStatusOut | None = None
```

**Why `Literal` instead of a plain `str`.** This is the schema-level
enforcement of the four states `docs/PLAN.md`'s data model section already
named (`interested|applied|rejected|hidden`). With `str`, the API would
silently accept `"aplied"` (typo) or `"maybe"` and store garbage. With
`Literal`, FastAPI validates it automatically and returns a 422 with a clear
message if the value isn't one of the four — for free, no extra code.

**Why `JobStatusIn` is a separate model from `JobStatusOut`, not reused.**
`JobStatusOut` has `id`, `job_id`, and `updated_at` — none of which the
*client* should ever set (the server assigns the id, the job_id comes from
the URL, and updated_at is server-stamped). `JobStatusIn` only has what the
client is actually allowed to send. This in/out split is the same reasoning
FastAPI's own docs use, and it's what stops a client from doing something
like PUTting an arbitrary `id` and silently overwriting the wrong row.

### 3. Add the endpoint

Open `backend/app/api/jobs.py`. Add the import and a new route:

```python
from sqlalchemy.orm import Session, selectinload

from app.models import Job, JobStatus
from app.schemas import JobOut, JobStatusIn, JobStatusOut
```

```python
@router.put("/jobs/{job_id}/status", response_model=JobStatusOut)
def set_job_status(job_id: int, body: JobStatusIn, db: Session = Depends(get_db)) -> JobStatus:
    if db.get(Job, job_id) is None:
        raise HTTPException(status_code=404, detail="job not found")

    status = db.execute(
        select(JobStatus).where(JobStatus.job_id == job_id)
    ).scalar_one_or_none()

    if status is None:
        status = JobStatus(job_id=job_id, state=body.state, notes=body.notes)
        db.add(status)
    else:
        status.state = body.state
        status.notes = body.notes

    db.commit()
    db.refresh(status)
    return status
```

Also eager-load `status` in the two existing `GET` routes so `JobOut` can
actually include it. Change `list_jobs`'s query from:

```python
stmt = select(Job).order_by(Job.posted_at.desc().nullslast())
```

to:

```python
stmt = select(Job).options(selectinload(Job.status)).order_by(Job.posted_at.desc().nullslast())
```

and in `get_job`, replace `db.get(Job, job_id)` with:

```python
job = db.execute(
    select(Job).options(selectinload(Job.status)).where(Job.id == job_id)
).scalar_one_or_none()
```

**Why `PUT`, not `POST`.** The semantics here are "set this job's status to
X," and calling it twice with the same body produces the same end state
either way (that's what makes an operation *idempotent* — the technical
property `PUT` implies in REST convention, unlike `POST` which usually means
"create a new thing," and would be wrong here since you don't want a second
`job_status` row every time someone re-clicks "Applied"). Your endpoint
already implements this correctly: it looks for an existing row and updates
it, or creates one only if none exists yet — that upsert logic is what
actually makes it safe to call as `PUT`.

**Why `selectinload`, and why this matters even though nothing looks
broken without it.** Without it, accessing `job.status` when Pydantic
serializes each `JobOut` triggers a separate lazy-loaded SQL query *per
job*, on demand. For one job that's invisible. For a `GET /jobs` response
listing hundreds of jobs, that's hundreds of extra round-trips to
Postgres for one API call — the classic **N+1 query problem**. `selectinload`
tells SQLAlchemy up front "also fetch every related `JobStatus` for this
whole result set," which it does in one additional query (`WHERE job_id IN
(...)`) instead of one-per-row. This is a real production performance
concern, not a style nitpick — worth understanding now while the row counts
are small enough that you'd never notice the slowdown by accident.

### 4. Allow PUT through CORS

Open `backend/app/main.py`. Find the `CORSMiddleware` you added in Phase 3:

```python
app.add_middleware(
    CORSMiddleware,
    allow_origins=["http://localhost:5173"],
    allow_methods=["GET"],
    allow_headers=["*"],
)
```

Change `allow_methods` to:

```python
    allow_methods=["GET", "PUT"],
```

This is the exact follow-up flagged back in the Phase 3 doc: only `GET` was
allowed because that was all the API exposed at the time. Skipping this
step produces a CORS error identical in shape to the one you already
debugged in Phase 3 — good to recognize on sight if it comes up again.

Uvicorn's `--reload` picks this up automatically; no restart needed for
local dev.

---

## Part B — Frontend

### 5. Extend the types and API client

Open `src/api/types.ts`. Add:

```ts
export type JobState = 'interested' | 'applied' | 'rejected' | 'hidden'

export interface JobStatus {
  id: number
  job_id: number
  state: JobState
  notes: string | null
  updated_at: string
}
```

and add one field to `Job`:

```ts
export interface Job {
  id: number
  ...
  first_seen_at: string
  status: JobStatus | null
}
```

Open `src/api/client.ts`. Update the existing `import type { Job } from
'./types'` line to also pull in the two new types, and add the function:

```ts
import type { Job, JobState, JobStatus } from './types'

export async function setJobStatus(
  jobId: number,
  body: { state: JobState; notes?: string | null },
): Promise<JobStatus> {
  const res = await fetch(`${API_BASE}/jobs/${jobId}/status`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  })
  if (!res.ok) {
    throw new Error(`PUT /jobs/${jobId}/status failed: ${res.status}`)
  }
  return res.json()
}
```

### 6. Add the tracking form to JobDetail, with an optimistic update

This is the part worth slowing down for — it's the actual "mutations +
optimistic updates" lesson. Open `src/components/JobDetail.tsx` and replace
it with:

```tsx
import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { getJob, setJobStatus } from '../api/client'
import type { Job, JobState } from '../api/types'

interface JobDetailProps {
  jobId: number
  onBack: () => void
}

const STATES: JobState[] = ['interested', 'applied', 'rejected', 'hidden']

export function JobDetail({ jobId, onBack }: JobDetailProps) {
  const queryClient = useQueryClient()
  const [notes, setNotes] = useState('')

  const { data, isLoading, isError, error } = useQuery({
    queryKey: ['jobs', jobId],
    queryFn: () => getJob(jobId),
  })

  const mutation = useMutation({
    mutationFn: (state: JobState) => setJobStatus(jobId, { state, notes }),

    // Fires immediately, before the request resolves — this is what makes
    // the click feel instant instead of waiting on a round-trip.
    onMutate: async (state) => {
      await queryClient.cancelQueries({ queryKey: ['jobs', jobId] })
      const previous = queryClient.getQueryData<Job>(['jobs', jobId])

      queryClient.setQueryData<Job>(['jobs', jobId], (old) =>
        old
          ? {
              ...old,
              status: {
                id: old.status?.id ?? -1,
                job_id: jobId,
                state,
                notes: notes || null,
                updated_at: new Date().toISOString(),
              },
            }
          : old,
      )

      return { previous }
    },

    // If the request actually failed, undo the optimistic change.
    onError: (_err, _state, context) => {
      if (context?.previous) {
        queryClient.setQueryData(['jobs', jobId], context.previous)
      }
    },

    // Whether it succeeded or failed, resync with the server's real state —
    // both the detail query and the list query, so JobCard's badge updates too.
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['jobs'] })
    },
  })

  if (isLoading) return <p>Loading…</p>
  if (isError) return <p>Failed to load job: {error.message}</p>
  if (!data) return null

  return (
    <div>
      <button onClick={onBack}>&larr; Back to list</button>
      <h2>{data.title}</h2>
      <p>
        {data.company}
        {data.location ? ` — ${data.location}` : ''}
        {data.remote ? ' — remote' : ''}
      </p>
      {data.salary_min && data.salary_max && (
        <p>
          ${data.salary_min.toLocaleString()} – ${data.salary_max.toLocaleString()}
        </p>
      )}
      <a href={data.url} target="_blank" rel="noreferrer">
        View original posting
      </a>
      {data.description && <p>{data.description}</p>}

      <div>
        <p>Status: {data.status?.state ?? 'none'}</p>

        <textarea
          placeholder="Notes…"
          defaultValue={data.status?.notes ?? ''}
          onChange={(e) => setNotes(e.target.value)}
        />

        {STATES.map((state) => (
          <button
            key={state}
            disabled={mutation.isPending}
            onClick={() => mutation.mutate(state)}
          >
            {state}
          </button>
        ))}
      </div>
    </div>
  )
}
```

Walking through why this is shaped the way it is:

**`useMutation` vs `useQuery`.** `useQuery` is for reading — it runs
automatically whenever its key changes. `useMutation` is for writing — it
does *nothing* until you explicitly call `mutation.mutate(...)`, because
you never want a `PUT` firing on its own the way a `GET` safely can.

**The three callbacks (`onMutate`, `onError`, `onSettled`) are the standard
optimistic-update recipe, not a one-off pattern.** You'll see this exact
three-callback shape in TanStack Query's own docs for any mutation that
wants instant-feeling UI:
- `onMutate` runs *before* the network request resolves. It snapshots the
  current cached data (so you can undo), then writes the new value into the
  cache directly with `setQueryData` — this is what makes the status button
  update the instant you click it, instead of after a round-trip.
- `onError` only matters if the request actually fails (e.g. you stop
  `uvicorn` mid-click). It rolls the cache back to the snapshot from
  `onMutate`, so the UI doesn't keep showing a state that was never actually
  saved.
- `onSettled` runs after either outcome and calls `invalidateQueries`,
  which tells TanStack Query "the cached data for these keys might be
  stale, refetch it." This reconciles your optimistic guess with whatever
  the server actually persisted — important because your optimistic update
  above fakes an `id` of `-1` and a client-side timestamp, neither of which
  is real.

**Why `invalidateQueries({ queryKey: ['jobs'] })` and not just `['jobs',
jobId]`.** This is exactly the payoff of the `queryKey` convention flagged
back in the Phase 3 docs — prefixing the detail query with the same root
key (`'jobs'`) as the list query. Invalidating the shared prefix `['jobs']`
matches *both* `['jobs']` (the list) and `['jobs', jobId]` (this detail
view), so `JobCard`'s status badge (next step) updates too, from one call.

**Why `notes` is separate `useState`, not read from `data.status.notes`
directly at mutate-time.** The textarea needs to be an editable, controlled
value independent of the query cache — you're allowed to type into it
before ever clicking a status button. `defaultValue` (not `value`) seeds it
from the existing note without turning it into a fully controlled input
tied to every keystroke re-render; this is intentionally a lighter-weight
pattern than `FilterBar`'s controlled input from Phase 3, since there's no
debounced network call tied to typing here — only the button click sends
anything.

### 7. Show status on the list too

Open `src/components/JobCard.tsx` and add a badge:

```tsx
export function JobCard({ job, onSelect }: JobCardProps) {
  return (
    <li>
      <button onClick={() => onSelect(job.id)}>
        <strong>{job.title}</strong> — {job.company}
        {job.location ? ` (${job.location})` : ''}
        {job.remote ? ' 🌐 remote' : ''}
        {job.status ? ` [${job.status.state}]` : ''}
      </button>
    </li>
  )
}
```

This works with zero other changes because `job.status` is already coming
back on every `GET /jobs` response now, thanks to `selectinload` in Step 3
— `JobCard` just needed to read a field that's already there.

---

## Verify

With uvicorn (restart it after the backend edits so the new route is
registered — `--reload` should catch this, but confirm `/docs` shows `PUT
/jobs/{job_id}/status`), port-forward, and `npm run dev` all running:

- Open a job's detail view, click "applied." Confirm the status line
  updates instantly (that's the optimistic update, not a network round
  trip you're seeing).
- Go back to the list. Confirm that job's card now shows `[applied]`.
- Reload the whole page (hard refresh). Confirm the status **persists** —
  this is the real test, since it proves the value came from Postgres via
  `GET /jobs/{id}`, not just from client-side cache.
- Type a note, click a different status. Confirm both the state and note
  update together.
- With `uvicorn` stopped, click a status button. Confirm the UI's
  optimistic update reverts back (via `onError`) instead of staying stuck
  on a value that was never actually saved. Restart `uvicorn` after.

---

## Where this leaves you

```
backend/app/
  models.py     (updated: Job <-> JobStatus back_populates relationship)
  schemas.py    (updated: JobStatusIn/Out, JobOut.status)
  main.py       (updated: CORS allow_methods includes PUT)
  api/jobs.py   (updated: PUT /jobs/{id}/status, selectinload on GETs)
frontend/src/
  api/types.ts    (updated: JobStatus, JobState, Job.status)
  api/client.ts   (updated: setJobStatus)
  components/
    JobDetail.tsx  (updated: status form + optimistic useMutation)
    JobCard.tsx    (updated: status badge)
```

Not yet done (deliberately deferred):

- No "clear status" (delete) endpoint — right now once a job has a status
  it can be changed but not removed. Small addition if you want it.
- No k8s redeploy yet — you've been running this against local `uvicorn`
  + `npm run dev`. Per the Phase 3 rule, only rebuild/reload the container
  images at phase boundaries, not for every change; do that once Phase 4
  is further along, covering all of Phase 4's changes at once rather than
  per-step.
- Saved searches and additional job sources (Lever, Ashby, etc.) — the
  other two pieces of Phase 4, separate docs when you're ready for them.

When this is verified, let's talk through saved searches or a new source
next.
