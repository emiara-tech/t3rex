// A PR cache is scoped to its merge ref. Read GitHub's successful step metadata
// across refs instead. Never download or execute a PR artifact on a push.
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'

export async function previousCheck(api, repo, heads, key) {
  for (const head of heads) {
    const { workflow_runs } = await api(
      '/actions/workflows/desktop.yml/runs?status=success&head_sha=' + head + '&per_page=5',
    )
    for (const run of workflow_runs) {
      if (
        run.head_repository?.full_name !== repo ||
        run.head_sha !== head ||
        run.conclusion !== 'success' ||
        !['push', 'pull_request', 'workflow_dispatch'].includes(run.event)
      )
        continue
      const { jobs } = await api('/actions/runs/' + run.id + '/jobs')
      if (
        jobs.some(
          (job) =>
            job.conclusion === 'success' &&
            job.steps?.some(
              (step) => step.name === 'Verified shared checks ' + key && step.conclusion === 'success',
            ),
        )
      )
        return run.html_url
    }
  }
}

export function checkKey(env, output) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        output('git', 'rev-parse', 'HEAD^{tree}'),
        // The same tree can need different suites against different bases.
        env.REVIEW_EXACT === 'true',
        env.REVIEW_BACKEND === 'true',
        env.RUNNER_OS,
        env.RUNNER_ARCH,
        env.ImageOS,
        env.ImageVersion,
        process.version,
        output('pnpm', '-v'),
        output('rustc', '-vV'),
        output('cargo', '-V'),
        output('rustfmt', '-V'),
        output('cargo', 'clippy', '-V'),
        output('uname', '-r'),
        env.CARGO_PROFILE_DEV_DEBUG,
      ]),
    )
    .digest('hex')
}

if (import.meta.main) {
  const env = process.env
  const output = (...cmd) => execFileSync(cmd[0], cmd.slice(1), { encoding: 'utf8' }).trim()
  const key = checkKey(env, output)
  let prior
  if (env.GITHUB_EVENT_NAME !== 'pull_request' && env.FORCE !== 'true') {
    const api = async (path) => {
      const response = await fetch(env.GITHUB_API_URL + '/repos/' + env.GITHUB_REPOSITORY + path, {
        headers: { Authorization: 'Bearer ' + env.GH_TOKEN },
        signal: AbortSignal.timeout(4000),
      })
      if (!response.ok) throw Error('GitHub HTTP ' + response.status)
      return response.json()
    }
    // On merge pushes the PR head is the second parent. A changed merge tree
    // cannot match even when the PR head is identical.
    const [head, , second] = output('git', 'rev-list', '--parents', '-n', '1', 'HEAD').split(' ')
    try {
      prior = await previousCheck(api, env.GITHUB_REPOSITORY, [head, second].filter(Boolean), key)
    } catch (error) {
      console.warn('Running checks because lookup failed:', error.message)
    }
  }
  if (prior) console.log('Reusing shared checks from', prior)
  appendFileSync(env.GITHUB_OUTPUT, 'key=' + key + '\nreuse=' + Boolean(prior) + '\n')
}
