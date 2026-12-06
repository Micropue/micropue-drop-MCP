import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { readDropConfig } from './config.js';
import { DropClient } from './drop/client.js';
import { DropMcpError, formatError, inputError } from './errors.js';
import { resolveExpiresAt } from './expiry.js';
import { publishSite } from './publish.js';
import { createSiteSnapshot, loadDirectorySnapshot, normalizeSlug } from './site.js';
const SERVER_NAME = 'drop-mcp';
const SERVER_VERSION = '0.1.6';
export function createDefaultRuntime(env = process.env, cwd = process.cwd()) {
    let config;
    let client;
    const getConfig = () => {
        config ??= readDropConfig(env, cwd);
        return config;
    };
    return {
        getClient() {
            if (client)
                return client;
            const current = getConfig();
            client = new DropClient({
                apiKey: current.apiKey,
                baseUrl: current.baseUrl,
                timeoutMs: current.timeoutMs
            });
            return client;
        },
        getPublishEnvironment() {
            const current = getConfig();
            return {
                allowedRoots: current.allowedRoots,
                cwd: current.cwd
            };
        }
    };
}
function success(text, structuredContent) {
    return {
        content: [{ type: 'text', text }],
        structuredContent
    };
}
function failure(error) {
    const known = error instanceof DropMcpError;
    return {
        content: [{ type: 'text', text: formatError(error) }],
        isError: true,
        structuredContent: {
            ok: false,
            error: {
                code: known ? error.code : 'internal_error',
                message: error instanceof Error ? error.message : '未知错误',
                ...(known && error.statusCode !== undefined ? { status: error.statusCode } : {}),
                ...(known && error.apiCode ? { apiCode: error.apiCode } : {}),
                ...(known && error.requestId ? { requestId: error.requestId } : {}),
                ...(known && error.retryAfterSeconds !== undefined
                    ? { retryAfterSeconds: error.retryAfterSeconds }
                    : {}),
                ...(known && error.issues?.length ? { issues: error.issues } : {}),
                ...(known && error.hint ? { hint: error.hint } : {})
            }
        }
    };
}
function slugInput() {
    return z.string()
        .min(1)
        .max(40)
        .describe('DROP 项目 slug，1–40 位小写字母、数字或连字符；大写会自动转小写。' +
        '传入已有 slug 会更新该项目的全部文件，不会创建重复项目；更新站点时应继续使用原 slug。');
}
function siteSourceInput() {
    return {
        path: z.string().min(1).optional().describe('Preferred source: absolute path to a local build directory containing the complete multi-file static site. ' +
            'Must be under DROP_ALLOWED_ROOTS, which defaults to the user home directory.'),
        files: z.array(z.object({
            path: z.string().min(1).max(120),
            content: z.string()
        })).min(1).max(20).optional().describe('Fallback only. Inline files for a tiny demo or when the user explicitly requests inline content. ' +
            'For normal sites, prefer path and a multi-file project with index.html plus CSS/JS assets; do not default to a single-file project.'),
        ignoreUnsupported: z.boolean().optional().describe('When publishing a directory, explicitly skip unsupported regular files instead of failing. Defaults to false.'),
        message: z.string().max(200).optional().describe('Optional deployment message.')
    };
}
function expiryInput() {
    return {
        expiresAt: z.string().optional().describe('Optional project expiration date-time in ISO-8601 format, e.g. 2027-01-31T23:59:59.000Z. ' +
            'The project is deleted automatically after this time. ' +
            'When creating a new project the expiry is part of creation; on drop_update_site it additionally sets or changes the expiry of the existing project.'),
        expiresInDays: z.number().int().min(1).max(3650).optional().describe('Optional relative expiration in whole days from now (1–3650), alternative to expiresAt. Do not provide both.')
    };
}
function publishText(result) {
    const lines = [
        result.action === 'created' ? '已创建并发布静态站点。' : '已更新并部署已有静态站点。',
        `公开地址: ${result.url}`,
        `项目 ID: ${result.projectId}`,
        `slug: ${result.slug}`,
        `revision: ${result.revision}`,
        `文件: ${result.fileCount} 个，共 ${result.totalBytes} 字节`
    ];
    if (result.expiresAt)
        lines.push(`有效期至: ${result.expiresAt}（到期后自动删除）`);
    if (!result.publiclyAccessible)
        lines.push('注意: 站点当前不是公开可访问状态。');
    if (result.retriedAfterConflict)
        lines.push('说明: 部署遇到 revision 冲突，已重新读取并成功重试。');
    if (result.warnings.length > 0) {
        lines.push('', ...result.warnings.map(warning => `警告: ${warning}`));
    }
    return lines.join('\n');
}
function jsonText(value) {
    return JSON.stringify(value, null, 2);
}
function requireName(raw, fallback) {
    const name = raw?.trim() || fallback;
    if (Array.from(name).length > 80) {
        throw inputError('项目名称不能超过 80 个字符。');
    }
    return name;
}
function normalizeMessage(raw) {
    const message = raw?.trim();
    if (!message)
        return undefined;
    if (message.length > 200)
        throw inputError('部署说明不能超过 200 个字符。');
    return message;
}
async function executeSitePublish(runtime, input, requireExisting) {
    try {
        const sources = Number(Boolean(input.path)) + Number(Boolean(input.files));
        if (sources !== 1) {
            throw inputError('path 和 files 必须且只能提供一个。');
        }
        const slug = normalizeSlug(input.slug);
        let snapshot;
        if (input.path) {
            const environment = runtime.getPublishEnvironment();
            snapshot = await loadDirectorySnapshot({
                sourcePath: input.path,
                allowedRoots: environment.allowedRoots,
                cwd: environment.cwd,
                ignoreUnsupported: input.ignoreUnsupported ?? false
            });
        }
        else {
            snapshot = createSiteSnapshot(input.files ?? []);
        }
        const message = normalizeMessage(input.message);
        const expiresAt = resolveExpiresAt({
            ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
            ...(input.expiresInDays === undefined ? {} : { expiresInDays: input.expiresInDays })
        });
        const result = await publishSite(runtime.getClient(), {
            slug,
            name: requireName(input.name, slug),
            ...(message === undefined ? {} : { message }),
            ...(expiresAt == null ? {} : { expiresAt }),
            snapshot,
            requireExisting
        });
        return success(publishText(result), { ok: true, ...result });
    }
    catch (error) {
        return failure(error);
    }
}
function isPreconditionFailed(error) {
    return error instanceof DropMcpError && error.statusCode === 412;
}
export function createDropMcpServer(runtime = createDefaultRuntime()) {
    const server = new McpServer({ name: SERVER_NAME, version: SERVER_VERSION }, { capabilities: { tools: {} } });
    server.registerTool('drop_whoami', {
        title: 'DROP account and connectivity check',
        description: 'Verify DROP_API_KEY connectivity and return the current DROP account, key scopes, and limits. It never returns the secret key.',
        inputSchema: z.object({}),
        annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: true
        }
    }, async () => {
        try {
            const me = await runtime.getClient().me();
            const text = [
                'DROP API 连接正常。',
                `账号: @${me.account.username} (${me.account.nickname})`,
                `Key: ${me.key.name} (${me.key.prefix}...)`,
                `Scopes: ${me.key.scopes.join(', ') || '(none)'}`,
                `限制: ${me.limits.projects} 个项目，每项目 ${me.limits.filesPerProject} 个文件，单文件 ${me.limits.fileBytes} 字节，总计 ${me.limits.projectBytes} 字节`
            ].join('\n');
            return success(text, { ok: true, ...me });
        }
        catch (error) {
            return failure(error);
        }
    });
    server.registerTool('drop_list_projects', {
        title: 'List DROP projects',
        description: 'List static-site projects owned by the current DROP account. Supports search by name or slug and pagination.',
        inputSchema: z.object({
            query: z.string().max(80).optional().describe('Search text for project name or slug.'),
            page: z.number().int().min(1).optional().describe('One-based page number. Defaults to 1.'),
            perPage: z.number().int().min(1).max(100).optional().describe('Items per page (1–100). Defaults to 20.'),
            sort: z.enum(['updated_desc', 'created_desc', 'name_asc']).optional()
        }),
        annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: true
        }
    }, async (input) => {
        try {
            const result = await runtime.getClient().listProjects({
                ...(input.page === undefined ? {} : { page: input.page }),
                ...(input.perPage === undefined ? {} : { perPage: input.perPage }),
                ...(input.query === undefined ? {} : { q: input.query }),
                ...(input.sort === undefined ? {} : { sort: input.sort })
            });
            const text = `共 ${result.pagination.total} 个项目。\n${jsonText(result)}`;
            return success(text, { ok: true, ...result });
        }
        catch (error) {
            return failure(error);
        }
    });
    server.registerTool('drop_get_project', {
        title: 'Get a DROP project',
        description: 'Get one DROP project including its current revision, public URL, metadata, folders, and file contents. Provide exactly one of projectId or slug.',
        inputSchema: z.object({
            projectId: z.string().min(1).max(100).optional().describe('DROP project UUID.'),
            slug: slugInput().optional()
        }),
        annotations: {
            readOnlyHint: true,
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: true
        }
    }, async (input) => {
        try {
            const provided = Number(Boolean(input.projectId)) + Number(Boolean(input.slug));
            if (provided !== 1) {
                throw inputError('projectId 和 slug 必须且只能提供一个。');
            }
            const client = runtime.getClient();
            const project = input.projectId
                ? (await client.getProject(input.projectId)).project
                : await client.getProjectBySlug(normalizeSlug(input.slug));
            return success(jsonText(project), { ok: true, project });
        }
        catch (error) {
            return failure(error);
        }
    });
    server.registerTool('drop_publish_site', {
        title: 'Create a static site on DROP',
        description: [
            'Create a new public DROP static-site project, then return its public URL.',
            'For backward compatibility, passing an existing slug updates that project and returns action="deployed"; however, prefer drop_update_site when the user explicitly asks to update or redeploy an existing site.',
            'When creating a separate project, choose a new unused slug.',
            'Prefer path and publish a complete multi-file build directory, normally index.html plus CSS/JS assets. Do not default to creating a single-file project.',
            'Inline files are only a fallback for a tiny demo or when the user explicitly asks for inline content.',
            'Provide exactly one source: path (a local directory restricted by DROP_ALLOWED_ROOTS, which defaults to the user home directory) or files (inline path/content pairs).',
            'DROP accepts only .html, .css, and .js files: at most 20 files, 512 KiB per file, and 1 MiB total.',
            'Existing projects are deployed with optimistic concurrency (If-Match) and one conflict retry.'
        ].join(' '),
        inputSchema: z.object({
            slug: slugInput(),
            name: z.string().min(1).max(80).optional().describe('Project name used only when creating a new project. Defaults to the slug. ' +
                'When an existing slug is reused for an update, the existing project name is kept.'),
            ...siteSourceInput(),
            ...expiryInput()
        }),
        annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: true
        }
    }, async (input) => executeSitePublish(runtime, input, false));
    server.registerTool('drop_update_site', {
        title: 'Update an existing static site on DROP',
        description: [
            'Update an existing DROP static-site project identified by slug, then return its public URL.',
            'Always pass the exact existing slug. The complete file snapshot is atomically replaced and the tool returns action="deployed"; it never creates a new project.',
            'If the slug is unknown, first use drop_list_projects or drop_get_project to discover it. If no project exists, use drop_publish_site to create one.',
            'The existing project name, visibility, and enabled state are not changed, unless expiresAt or expiresInDays is provided to set a new expiration.',
            'Prefer path and publish a complete multi-file build directory, normally index.html plus CSS/JS assets. Do not default to creating a single-file project.',
            'Inline files are only a fallback for a tiny demo or when the user explicitly asks for inline content.',
            'Provide exactly one source: path (a local directory restricted by DROP_ALLOWED_ROOTS, which defaults to the user home directory) or files (inline path/content pairs).',
            'DROP accepts only .html, .css, and .js files: at most 20 files, 512 KiB per file, and 1 MiB total.',
            'Updates use optimistic concurrency (If-Match) and one conflict retry.'
        ].join(' '),
        inputSchema: z.object({
            slug: slugInput().describe('要更新的已有 DROP 项目 slug，1–40 位小写字母、数字或连字符；大写会自动转小写。' +
                '必须传入已存在的 slug；如果不知道 slug，先用 drop_list_projects 或 drop_get_project 查询。'),
            ...siteSourceInput(),
            ...expiryInput()
        }),
        annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: true
        }
    }, async (input) => executeSitePublish(runtime, input, true));
    server.registerTool('drop_set_project_expiry', {
        title: 'Set or clear a DROP project expiration',
        description: [
            'Set, change, clear, or read the automatic expiration date of a DROP project.',
            'When the expiration date passes, DROP deletes the project automatically; a project without an expiration is kept permanently.',
            'Identify the project by exactly one of projectId or slug.',
            'To set an expiry, provide exactly one of expiresAt (an ISO-8601 date-time) or expiresInDays (whole days from now).',
            'To remove the expiry, pass expiresAt: null.',
            'When neither is provided, the tool only reports the current expiration without changing anything.',
            'Updates use optimistic concurrency (If-Match) and one conflict retry.'
        ].join(' '),
        inputSchema: z.object({
            projectId: z.string().min(1).max(100).optional().describe('DROP project UUID.'),
            slug: slugInput().optional(),
            expiresAt: z.string().nullable().optional().describe('New expiration date-time in ISO-8601 format, e.g. 2027-01-31T23:59:59.000Z. ' +
                'Time zones are converted to UTC. Pass null to remove the expiration so the project is kept permanently.'),
            expiresInDays: z.number().int().min(1).max(3650).optional().describe('New expiration as whole days from now (1–3650), alternative to expiresAt. Do not provide both.')
        }),
        annotations: {
            readOnlyHint: false,
            destructiveHint: true,
            idempotentHint: false,
            openWorldHint: true
        }
    }, async (input) => {
        try {
            const provided = Number(Boolean(input.projectId)) + Number(Boolean(input.slug));
            if (provided !== 1) {
                throw inputError('projectId 和 slug 必须且只能提供一个。');
            }
            const resolved = resolveExpiresAt({
                ...(input.expiresAt === undefined ? {} : { expiresAt: input.expiresAt }),
                ...(input.expiresInDays === undefined ? {} : { expiresInDays: input.expiresInDays })
            });
            const client = runtime.getClient();
            const project = input.projectId
                ? (await client.getProject(input.projectId)).project
                : await client.getProjectBySlug(normalizeSlug(input.slug));
            if (resolved === undefined) {
                const text = project.expiresAt
                    ? `当前有效期至 ${project.expiresAt}，到期后项目将被自动删除。`
                    : '该项目当前没有设置有效期，将永久保留。';
                return success(text, { ok: true, expiresAt: project.expiresAt ?? null, project });
            }
            let current = project;
            for (let attempt = 0; attempt < 2; attempt += 1) {
                try {
                    const updated = await client.updateProject(current.id, current.revision, {
                        expiresAt: resolved
                    });
                    const text = resolved === null
                        ? '已清除有效期，项目将永久保留。'
                        : `已设置有效期至 ${updated.expiresAt ?? resolved}，到期后项目将被自动删除。`;
                    return success(text, {
                        ok: true,
                        expiresAt: updated.expiresAt ?? null,
                        project: updated
                    });
                }
                catch (error) {
                    if (!isPreconditionFailed(error) || attempt > 0)
                        throw error;
                    current = (await client.getProject(current.id)).project;
                }
            }
            throw new DropMcpError('update_failed', '设置有效期未完成。');
        }
        catch (error) {
            return failure(error);
        }
    });
    return server;
}
//# sourceMappingURL=server.js.map