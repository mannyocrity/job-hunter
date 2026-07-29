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