import mongoose from 'mongoose';
import type { PermissionKey } from '@accupilot/shared';
import { env } from '../config/env.js';
import {
  AuditChecklist,
  AuditFinding,
  CalendarEvent,
  DocumentRecord,
  GstRecord,
  Office,
  ReconciliationJob,
  Task,
} from '../models/index.js';
import { AppError } from '../utils/errors.js';

export interface AiProviderStatus {
  configured: boolean;
  provider: 'unconfigured' | 'local_deterministic' | 'openai';
  model?: string;
  message: string;
}

const MAX_EXTERNAL_CONTEXT_CHARS = 3500;

export function getAiProviderStatus(): AiProviderStatus {
  const provider =
    (process.env.AI_PROVIDER as 'unconfigured' | 'local_deterministic' | 'openai' | undefined) ||
    env.AI_PROVIDER;

  if (provider === 'unconfigured') {
    return {
      configured: false,
      provider: 'unconfigured',
      message:
        'AI Assistant is not configured. Set AI_PROVIDER=local_deterministic or configure AI_PROVIDER=openai with OPENAI_API_KEY in server environment variables.',
    };
  }

  if (provider === 'openai') {
    const key = process.env.OPENAI_API_KEY || env.OPENAI_API_KEY;
    const model = process.env.OPENAI_MODEL || env.OPENAI_MODEL || 'gpt-4o-mini';
    if (!key || !key.trim()) {
      return {
        configured: false,
        provider: 'openai',
        model,
        message:
          'AI_PROVIDER is set to openai, but OPENAI_API_KEY is missing in server environment variables.',
      };
    }
    return {
      configured: true,
      provider: 'openai',
      model,
      message: `External OpenAI provider (${model}) configured via server-side OPENAI_API_KEY. Requires Office external AI setting enabled.`,
    };
  }

  return {
    configured: true,
    provider: 'local_deterministic',
    message:
      'Local deterministic AI assistant active (strictly scoped to authorized office, permissions, and assigned client data).',
  };
}

function buildCompactAuthorizedContext(data: {
  docs: Array<{ originalFileName: string; financialYear: string; category: string; status: string }>;
  findings: Array<{ title: string; riskLevel: string; status: string; category?: string }>;
  recJobs: Array<{ jobType: string; status: string; summary?: Record<string, number> }>;
  gstRecords: Array<{ title: string; status: string; mismatches?: unknown[] }>;
  tasks: Array<{ title: string; priority: string; status: string; dueDate?: Date }>;
  calendarEvents: Array<{ title: string; category: string; dueDate: Date; deadlineVerifiedByCa: boolean }>;
  missingChecklistDocs: string[];
}): string {
  const lines: string[] = [];
  if (data.docs.length > 0) {
    lines.push(
      `Documents (${data.docs.length}): ${data.docs
        .slice(0, 8)
        .map((d) => `${d.originalFileName} [${d.category}/${d.financialYear}/${d.status}]`)
        .join('; ')}`,
    );
  }
  if (data.missingChecklistDocs.length > 0) {
    lines.push(`Missing Checklist Items: ${data.missingChecklistDocs.slice(0, 10).join(', ')}`);
  }
  if (data.findings.length > 0) {
    lines.push(
      `Audit Findings (${data.findings.length}): ${data.findings
        .slice(0, 8)
        .map((f) => `[${f.riskLevel}] ${f.title} (${f.status})`)
        .join('; ')}`,
    );
  }
  if (data.recJobs.length > 0) {
    lines.push(
      `Reconciliations (${data.recJobs.length}): ${data.recJobs
        .slice(0, 5)
        .map(
          (j) =>
            `${j.jobType} (${j.status}, exact=${j.summary?.exactMatched || 0}, suggested=${j.summary?.suggestedMatches || 0}, unmatched=${j.summary?.unmatchedLeft || 0})`,
        )
        .join('; ')}`,
    );
  }
  if (data.gstRecords.length > 0) {
    lines.push(
      `GST Assistant (${data.gstRecords.length}): ${data.gstRecords
        .slice(0, 5)
        .map((g) => `${g.title} (${g.status}, mismatches=${g.mismatches?.length || 0})`)
        .join('; ')}`,
    );
  }
  if (data.tasks.length > 0) {
    lines.push(
      `Pending Tasks (${data.tasks.length}): ${data.tasks
        .slice(0, 6)
        .map((t) => `${t.title} [${t.priority}/${t.status}]`)
        .join('; ')}`,
    );
  }
  if (data.calendarEvents.length > 0) {
    lines.push(
      `Compliance Events (${data.calendarEvents.length}): ${data.calendarEvents
        .slice(0, 6)
        .map(
          (e) =>
            `${e.title} (${new Date(e.dueDate).toISOString().slice(0, 10)}, caVerified=${e.deadlineVerifiedByCa})`,
        )
        .join('; ')}`,
    );
  }

  const joined = lines.join('\n') || 'No authorized matching records found in scope.';
  return joined.length > MAX_EXTERNAL_CONTEXT_CHARS
    ? `${joined.slice(0, MAX_EXTERNAL_CONTEXT_CHARS)}\n[Context truncated for token budget]`
    : joined;
}

async function callOpenAiProvider(params: {
  prompt: string;
  authorizedContext: string;
}): Promise<{ answer: string; model: string }> {
  const apiKey = (process.env.OPENAI_API_KEY || env.OPENAI_API_KEY || '').trim();
  const model = process.env.OPENAI_MODEL || env.OPENAI_MODEL || 'gpt-4o-mini';
  const timeoutMs = Number(process.env.OPENAI_TIMEOUT_MS || env.OPENAI_TIMEOUT_MS || 15000);

  if (!apiKey) {
    throw new AppError(
      'OPENAI_API_KEY is not configured on the server.',
      503,
      'AI_PROVIDER_NOT_CONFIGURED',
    );
  }

  let response: Response;
  try {
    response = await fetch('https://api.openai.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        model,
        temperature: 0.2,
        max_tokens: 500,
        messages: [
          {
            role: 'system',
            content:
              'You are AccuPilot AI Assistant for a Chartered Accountant office. Answer strictly using the authorized summary context below. Do not invent financial amounts, legal conclusions, or completed actions. Always remind that CA human review is required.',
          },
          {
            role: 'user',
            content: `Authorized Workspace Context:\n${params.authorizedContext}\n\nUser Question:\n${params.prompt}`,
          },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    const isTimeout =
      err instanceof Error && (err.name === 'TimeoutError' || err.name === 'AbortError');
    throw new AppError(
      isTimeout
        ? `OpenAI provider request timed out after ${timeoutMs}ms.`
        : 'Unable to reach OpenAI provider endpoint.',
      isTimeout ? 504 : 502,
      isTimeout ? 'AI_PROVIDER_TIMEOUT' : 'AI_PROVIDER_UNREACHABLE',
    );
  }

  if (!response.ok) {
    throw new AppError(
      `OpenAI provider returned HTTP ${response.status}. Verify API key, model access, and quota on the server.`,
      502,
      'AI_PROVIDER_ERROR',
      { upstreamStatus: response.status },
    );
  }

  const json = (await response.json()) as {
    choices?: Array<{ message?: { content?: string } }>;
    model?: string;
  };
  const answer = json.choices?.[0]?.message?.content?.trim();
  if (!answer) {
    throw new AppError(
      'OpenAI provider returned an empty completion payload.',
      502,
      'AI_PROVIDER_EMPTY_RESPONSE',
    );
  }

  return { answer, model: json.model || model };
}

export async function runScopedAiAssistantQuery(params: {
  officeId: mongoose.Types.ObjectId;
  role: 'CA_OWNER' | 'EMPLOYEE' | 'CLIENT';
  permissions: PermissionKey[];
  allowedClientIds: mongoose.Types.ObjectId[] | null; // null = CA_OWNER (all office clients)
  requestedClientId?: mongoose.Types.ObjectId;
  prompt: string;
}) {
  const status = getAiProviderStatus();
  if (!status.configured) {
    return { configured: false, status };
  }

  if (status.provider === 'openai') {
    const office = await Office.findById(params.officeId)
      .select('settings.aiExternalEnabled')
      .lean();
    if (!office?.settings?.aiExternalEnabled) {
      throw new AppError(
        'External AI processing is disabled in Office Settings. Enable "Allow External AI Providers" in Office Settings or switch AI_PROVIDER=local_deterministic.',
        403,
        'EXTERNAL_AI_DISABLED_FOR_OFFICE',
      );
    }
  }

  const isOwner = params.role === 'CA_OWNER';
  const perms = new Set(params.permissions);
  const canDocs = isOwner || perms.has('documents.view');
  const canAudit = isOwner || perms.has('audit.view') || perms.has('audit.review');
  const canReports = isOwner || perms.has('reports.view');
  const canTasks = isOwner || perms.has('tasks.view');
  const canReminders = isOwner || perms.has('reminders.view');

  const clientFilter = params.requestedClientId
    ? { clientId: params.requestedClientId }
    : params.allowedClientIds !== null
      ? { clientId: { $in: params.allowedClientIds } }
      : {};

  const [docs, findings, recJobs, gstRecords, tasks, calendarEvents, checklists] =
    await Promise.all([
      canDocs
        ? DocumentRecord.find({
            office_id: params.officeId,
            ...clientFilter,
            status: { $nin: ['ARCHIVED', 'DELETED'] },
            isLatestVersion: true,
          })
            .sort({ createdAt: -1 })
            .limit(20)
            .select('originalFileName financialYear category status')
            .lean()
        : Promise.resolve([]),
      canAudit
        ? AuditFinding.find({
            office_id: params.officeId,
            ...clientFilter,
          })
            .sort({ createdAt: -1 })
            .limit(20)
            .select('title riskLevel status category explanation evidence')
            .lean()
        : Promise.resolve([]),
      canAudit || canReports
        ? ReconciliationJob.find({
            office_id: params.officeId,
            ...clientFilter,
          })
            .sort({ createdAt: -1 })
            .limit(10)
            .select('jobType status summary')
            .lean()
        : Promise.resolve([]),
      canAudit || canReports
        ? GstRecord.find({
            office_id: params.officeId,
            ...clientFilter,
          })
            .sort({ createdAt: -1 })
            .limit(10)
            .select('title status summary mismatches')
            .lean()
        : Promise.resolve([]),
      canTasks
        ? Task.find({
            office_id: params.officeId,
            ...clientFilter,
            status: { $nin: ['COMPLETED', 'CANCELLED'] },
          })
            .sort({ dueDate: 1 })
            .limit(15)
            .select('title priority status dueDate')
            .lean()
        : Promise.resolve([]),
      canTasks || canReminders
        ? CalendarEvent.find({
            office_id: params.officeId,
            ...(params.requestedClientId
              ? { clientId: params.requestedClientId }
              : params.allowedClientIds !== null
                ? { $or: [{ clientId: { $in: params.allowedClientIds } }, { clientId: { $exists: false } }] }
                : {}),
            status: { $in: ['UPCOMING', 'OVERDUE'] },
          })
            .sort({ dueDate: 1 })
            .limit(15)
            .select('title category dueDate status deadlineVerifiedByCa')
            .lean()
        : Promise.resolve([]),
      canAudit || canDocs
        ? AuditChecklist.find({
            office_id: params.officeId,
            ...clientFilter,
          })
            .limit(5)
            .lean()
        : Promise.resolve([]),
    ]);

  const missingChecklistDocs = checklists.flatMap((c) =>
    (c.items || []).filter((i) => i.status === 'MISSING').map((i) => i.label),
  );

  const sources: Array<{ type: string; reference: string }> = [
    ...docs.slice(0, 5).map((d) => ({
      type: 'Document',
      reference: `${d.originalFileName} (${d.financialYear}/${d.category})`,
    })),
    ...findings.slice(0, 5).map((f) => ({
      type: 'AuditFinding',
      reference: `${f.title} [${f.riskLevel}]`,
    })),
    ...recJobs.slice(0, 3).map((j) => ({
      type: 'ReconciliationJob',
      reference: `${j.jobType} (${j.status})`,
    })),
  ];

  const suggestedNextActions: Array<{
    action: string;
    requiresHumanApproval: true;
    reason: string;
  }> = [];

  if (missingChecklistDocs.length > 0 && canDocs) {
    suggestedNextActions.push({
      action: 'SEND_DOCUMENT_REQUEST',
      requiresHumanApproval: true,
      reason: `Request ${missingChecklistDocs.length} missing checklist document(s) from client portal.`,
    });
  }

  const openFindings = findings.filter((f) =>
    ['AI_DETECTED', 'PENDING_REVIEW', 'ESCALATED'].includes(f.status),
  );
  if (openFindings.length > 0 && canAudit) {
    suggestedNextActions.push({
      action: 'REVIEW_AI_FINDINGS',
      requiresHumanApproval: true,
      reason: `${openFindings.length} finding(s) require qualified CA verification before confirmation.`,
    });
  }

  if (status.provider === 'openai') {
    const authorizedContext = buildCompactAuthorizedContext({
      docs,
      findings,
      recJobs,
      gstRecords,
      tasks,
      calendarEvents,
      missingChecklistDocs,
    });
    const openAiRes = await callOpenAiProvider({
      prompt: params.prompt,
      authorizedContext,
    });

    return {
      configured: true,
      status,
      response: {
        aiGenerated: true,
        label: 'AI-Generated Suggestion — Human Verification Required',
        requiresHumanApproval: true,
        provider: 'openai' as const,
        model: openAiRes.model,
        answer: openAiRes.answer,
        sources,
        suggestedNextActions,
        disclaimer:
          'Generated via configured server-side OpenAI provider strictly from authorized, non-sensitive summary records. AI never modifies accounting records or confirms findings without explicit human action.',
      },
    };
  }

  const promptLower = params.prompt.toLowerCase();
  const sections: string[] = [];

  if (canDocs && (promptLower.includes('document') || promptLower.includes('missing') || promptLower.includes('summary'))) {
    sections.push(
      `Authorized Documents (${docs.length} active): ${
        docs.length > 0
          ? docs
              .slice(0, 6)
              .map((d) => `${d.originalFileName} [${d.category}]`)
              .join(', ')
          : 'None uploaded in current scope.'
      }`,
    );
    if (missingChecklistDocs.length > 0) {
      sections.push(`Missing Checklist Documents: ${missingChecklistDocs.slice(0, 8).join(', ')}.`);
    }
  }

  if ((canAudit || canReports) && (promptLower.includes('reconcil') || promptLower.includes('mismatch') || promptLower.includes('gst'))) {
    const recSummary = recJobs.map(
      (j) =>
        `${j.jobType}: ${j.summary?.exactMatched || 0} exact matched, ${j.summary?.suggestedMatches || 0} suggested, ${j.summary?.unmatchedLeft || 0} unmatched`,
    );
    sections.push(
      `Reconciliations (${recJobs.length}): ${recSummary.length > 0 ? recSummary.join(' | ') : 'No reconciliation jobs run yet.'}`,
    );
    if (gstRecords.length > 0) {
      const totalMismatches = gstRecords.reduce((s, g) => s + (g.mismatches?.length || 0), 0);
      sections.push(
        `GST Assistant Records (${gstRecords.length}): ${totalMismatches} mismatch/discrepancy item(s) detected requiring human review.`,
      );
    }
  }

  if (canAudit && (promptLower.includes('finding') || promptLower.includes('risk') || promptLower.includes('audit') || sections.length === 0)) {
    sections.push(
      `Audit Findings (${findings.length} total, ${openFindings.length} awaiting review): ${
        findings.length > 0
          ? findings
              .slice(0, 5)
              .map((f) => `[${f.riskLevel}] ${f.title} (${f.status})`)
              .join('; ')
          : 'No findings recorded.'
      }`,
    );
  }

  if ((canTasks || canReminders) && (promptLower.includes('task') || promptLower.includes('calendar') || promptLower.includes('deadline') || promptLower.includes('next'))) {
    if (canTasks) {
      sections.push(
        `Pending Tasks (${tasks.length}): ${
          tasks.length > 0
            ? tasks
                .slice(0, 5)
                .map((t) => `${t.title} [${t.priority}/${t.status}]`)
                .join('; ')
            : 'No open tasks.'
        }`,
      );
    }
    sections.push(
      `Upcoming/Overdue Compliance Events (${calendarEvents.length}): ${
        calendarEvents.length > 0
          ? calendarEvents
              .slice(0, 5)
              .map(
                (e) =>
                  `${e.title} (${new Date(e.dueDate).toISOString().slice(0, 10)}, ${e.deadlineVerifiedByCa ? 'CA verified' : 'unverified deadline'})`,
              )
              .join('; ')
          : 'No upcoming calendar events.'
      }`,
    );
  }

  if (sections.length === 0) {
    sections.push(
      'Your authorized permissions and client assignments returned no accessible module sections for this prompt.',
    );
  }

  return {
    configured: true,
    status,
    response: {
      aiGenerated: true,
      label: 'AI-Generated Suggestion — Human Verification Required',
      requiresHumanApproval: true,
      provider: status.provider,
      answer: sections.join('\n\n'),
      sources,
      suggestedNextActions,
      disclaimer:
        'Generated strictly from records your account is authorized to access. AI never modifies accounting records or confirms findings without explicit human action.',
    },
  };
}
