import type {
  DropProject,
  DropProjectDeploymentResponse,
  DropProjectSummary
} from './drop/types.js'
import { DropMcpError, formatError } from './errors.js'
import type { SiteSnapshot } from './site.js'

export interface PublishSiteInput {
  slug: string
  name: string
  message?: string
  /** Normalized ISO-8601 UTC expiry; applied on create and on existing projects. */
  expiresAt?: string
  snapshot: SiteSnapshot
  requireExisting?: boolean
}

export interface PublishSiteResult {
  url: string
  projectId: string
  slug: string
  projectPath: string
  action: 'created' | 'deployed'
  revision: number
  deploymentId: string
  fileCount: number
  totalBytes: number
  visibility: 'public' | 'password'
  enabled: boolean
  expiresAt: string | null
  publiclyAccessible: boolean
  retriedAfterConflict: boolean
  warnings: string[]
}

export interface PublishClient {
  findProjectBySlug(slug: string): Promise<DropProjectSummary | null>
  createProject(input: {
    name: string
    slug: string
    visibility: 'public'
    folders: string[]
    files: Array<{ path: string; content: string }>
    message?: string
    expiresAt?: string | null
  }): Promise<DropProjectDeploymentResponse>
  deployProject(
    projectId: string,
    revision: number,
    input: {
      folders: string[]
      files: Array<{ path: string; content: string }>
      message?: string
    }
  ): Promise<DropProjectDeploymentResponse>
  updateProject(
    projectId: string,
    revision: number,
    input: { expiresAt: string | null }
  ): Promise<DropProject>
}

function responseError(message: string): DropMcpError {
  return new DropMcpError('invalid_api_response', message)
}

function validateResponse(
  response: DropProjectDeploymentResponse
): { project: DropProject; deployment: DropProjectDeploymentResponse['deployment'] } {
  if (!response || typeof response !== 'object') {
    throw responseError('DROP API 未返回部署结果。')
  }
  const { project, deployment } = response
  if (
    !project ||
    typeof project.id !== 'string' ||
    typeof project.name !== 'string' ||
    typeof project.url !== 'string' ||
    typeof project.slug !== 'string' ||
    typeof project.path !== 'string' ||
    (project.visibility !== 'public' && project.visibility !== 'password') ||
    typeof project.enabled !== 'boolean' ||
    !Number.isInteger(project.revision) ||
    project.revision < 1
  ) {
    throw responseError('DROP API 返回的项目信息不完整。')
  }
  if (
    !deployment ||
    typeof deployment.id !== 'string' ||
    !Number.isInteger(deployment.revision) ||
    deployment.revision < 1 ||
    typeof deployment.url !== 'string' ||
    !Number.isInteger(deployment.fileCount) ||
    deployment.fileCount < 1 ||
    !Number.isInteger(deployment.totalBytes) ||
    deployment.totalBytes < 0
  ) {
    throw responseError('DROP API 返回的部署信息不完整。')
  }
  return { project, deployment }
}

function accessWarnings(project: Pick<DropProject, 'enabled' | 'visibility'>): string[] {
  const warnings: string[] = []
  if (!project.enabled) {
    warnings.push('项目目前处于停用状态，公开地址暂时无法访问；本工具不会自动修改已有的启用状态。')
  }
  if (project.visibility === 'password') {
    warnings.push('项目受密码保护，访问公开地址时需要密码；本工具不会自动修改已有的可见性。')
  }
  return warnings
}

function isHttpStatus(error: unknown, status: number): boolean {
  return error instanceof DropMcpError && error.statusCode === status
}

/**
 * Applies an expiration to an already-existing project via PATCH, retrying
 * once after a revision conflict. Returns the API-reported expiresAt.
 *
 * A repeated conflict is rethrown without a statusCode so the caller's deploy
 * retry loop does not mistake a metadata conflict for a deployment conflict.
 */
async function applyProjectExpiry(
  client: PublishClient,
  projectId: string,
  slug: string,
  revision: number,
  expiresAt: string
): Promise<string | null> {
  let currentRevision = revision
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const updated = await client.updateProject(projectId, currentRevision, { expiresAt })
      return updated.expiresAt ?? null
    } catch (error) {
      if (!isHttpStatus(error, 412)) throw error
      if (attempt > 0) {
        throw new DropMcpError(
          'expiry_update_conflict',
          '设置有效期时持续遇到 revision 冲突，请稍后重试。'
        )
      }
      const refreshed = await client.findProjectBySlug(slug)
      if (!refreshed) {
        throw new DropMcpError(
          'project_not_found',
          `设置有效期时 revision 冲突，且无法重新找到 slug 为 "${slug}" 的项目。`
        )
      }
      currentRevision = refreshed.revision
    }
  }
  throw new DropMcpError('update_failed', '设置有效期未完成。')
}

export async function publishSite(
  client: PublishClient,
  input: PublishSiteInput
): Promise<PublishSiteResult> {
  const files = input.snapshot.files.map(file => ({
    path: file.path,
    content: file.content
  }))
  const warnings: string[] = []
  if (input.snapshot.ignored.length > 0) {
    const preview = input.snapshot.ignored.slice(0, 8).join(', ')
    const suffix = input.snapshot.ignored.length > 8
      ? ` 等 ${input.snapshot.ignored.length} 个文件`
      : ''
    warnings.push(`已跳过不支持的文件：${preview}${suffix}`)
  }

  let existing = await client.findProjectBySlug(input.slug)
  if (!existing && input.requireExisting) {
    throw new DropMcpError(
      'project_not_found',
      `未找到 slug 为 "${input.slug}" 的项目。`,
      {
        hint: '请先调用 drop_list_projects 或 drop_get_project 确认 slug；首次发布请使用 drop_publish_site。'
      }
    )
  }
  let action: 'created' | 'deployed' = existing ? 'deployed' : 'created'

  if (!existing) {
    try {
      const response = validateResponse(await client.createProject({
        name: input.name,
        slug: input.slug,
        visibility: 'public',
        folders: input.snapshot.folders,
        files,
        ...(input.message ? { message: input.message } : {}),
        ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt })
      }))
      return {
        url: response.project.url,
        projectId: response.project.id,
        slug: response.project.slug,
        projectPath: response.project.path,
        action: 'created',
        revision: response.deployment.revision,
        deploymentId: response.deployment.id,
        fileCount: response.deployment.fileCount,
        totalBytes: response.deployment.totalBytes,
        visibility: response.project.visibility,
        enabled: response.project.enabled,
        expiresAt: response.project.expiresAt ?? null,
        publiclyAccessible: response.project.enabled && response.project.visibility === 'public',
        retriedAfterConflict: false,
        warnings: [...warnings, ...accessWarnings(response.project)]
      }
    } catch (error) {
      if (!isHttpStatus(error, 409)) throw error

      // Another publisher may have created the same slug between our read and write.
      existing = await client.findProjectBySlug(input.slug)
      if (!existing) throw error
      action = 'deployed'
    }
  }

  let target = existing
  let retriedAfterConflict = false

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const response = validateResponse(await client.deployProject(
        target.id,
        target.revision,
        {
          folders: input.snapshot.folders,
          files,
          ...(input.message ? { message: input.message } : {})
        }
      ))

      // Deployment succeeded; a requested expiry is applied afterwards so the
      // file replacement and the metadata change never conflict with each other.
      let expiresAt = response.project.expiresAt ?? null
      if (input.expiresAt !== undefined) {
        try {
          expiresAt = await applyProjectExpiry(
            client,
            response.project.id,
            input.slug,
            response.project.revision,
            input.expiresAt
          )
        } catch (error) {
          warnings.push(`部署已成功，但设置有效期失败：${formatError(error)}`)
        }
      }

      return {
        url: response.project.url,
        projectId: response.project.id,
        slug: response.project.slug,
        projectPath: response.project.path,
        action,
        revision: response.deployment.revision,
        deploymentId: response.deployment.id,
        fileCount: response.deployment.fileCount,
        totalBytes: response.deployment.totalBytes,
        visibility: response.project.visibility,
        enabled: response.project.enabled,
        expiresAt,
        publiclyAccessible: response.project.enabled && response.project.visibility === 'public',
        retriedAfterConflict,
        warnings: [...warnings, ...accessWarnings(response.project)]
      }
    } catch (error) {
      if (!isHttpStatus(error, 412) || attempt > 0) throw error

      retriedAfterConflict = true
      const refreshed = await client.findProjectBySlug(input.slug)
      if (!refreshed) {
        throw new DropMcpError(
          'project_not_found',
          `部署时 revision 冲突，但随后无法重新找到 slug 为 "${input.slug}" 的项目。`
        )
      }
      target = refreshed
    }
  }

  throw new DropMcpError('deploy_failed', '部署未完成。')
}
