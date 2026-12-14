import mongoose from 'mongoose';
import { env } from '../config/env.js';
import {
  AuditChecklist,
  AuditFinding,
  CalendarEvent,
  DocumentRecord,
  GstRecord,
  ReconciliationJob,
  Task,
} from '../models/index.js';

export interface AiProviderStatus {
  configured: boolean;
  provider: 'unconfigured' | 'local_deterministic' | 'openai';
  message: string;
}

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
    if (!key || !key.trim()) {
      return {
        configured: false,
        provider: 'openai',
        message:
          'AI_PROVIDER is set to openai, but OPENAI_API_KEY is missing in server environment variables.',
      };
    }
    return {
      configured: true,
      provider: 'openai',
      message: 'External AI provider configured via server-side OPENAI_API_KEY.',
    };
  }

  return {
    configured: true,
    provider: 'local_deterministic',
    message: 'Local deterministic AI assistant active (strictly scoped to authorized office & assigned client data).',
  };
}

export async function runScopedAiAssistantQuery(params: {
  officeId: mongoose.Types.ObjectId;
  allowedClientIds: mongoose.Types.ObjectId[] | null; // null = CA_OWNER (all office clients)
  requestedClientId?: mongoose.Types.ObjectId;
  prompt: string;
}) {
  const status = getAiProviderStatus();
  if (!status.configured) {
    return { configured: false, status };
  }

  const clientFilter = params.requestedClientId
    ? { clientId: params.requestedClientId }
    : params.allowedClientIds !== null
      ? { clientId: { $in: params.allowedClientIds } }
      : {};

  const [docs, findings, recJobs, gstRecords, tasks, calendarEvents, checklists] =
    await Promise.all([
      DocumentRecord.find({
        office_id: params.officeId,
        ...clientFilter,
        status: { $nin: ['ARCHIVED', 'DELETED'] },
        isLatestVersion: true,
      })
        .sort({ createdAt: -1 })
        .limit(20)
        .select('originalFileName financialYear category status')
        .lean(),
      AuditFinding.find({
        office_id: params.officeId,
        ...clientFilter,
      })
        .sort({ createdAt: -1 })
        .limit(20)
        .select('title riskLevel status category explanation evidence')
        .lean(),
      ReconciliationJob.find({
        office_id: params.officeId,
        ...clientFilter,
      })
        .sort({ createdAt: -1 })
        .limit(10)
        .select('jobType status summary')
        .lean(),
      GstRecord.find({
        office_id: params.officeId,
        ...clientFilter,
      })
        .sort({ createdAt: -1 })
        .limit(10)
        .select('title status summary mismatches')
        .lean(),
      Task.find({
        office_id: params.officeId,
        ...clientFilter,
        status: { $nin: ['COMPLETED', 'CANCELLED'] },
      })
        .sort({ dueDate: 1 })
        .limit(15)
        .select('title priority status dueDate')
        .lean(),
      CalendarEvent.find({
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
        .lean(),
      AuditChecklist.find({
        office_id: params.officeId,
        ...clientFilter,
      })
        .limit(5)
        .lean(),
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

  const promptLower = params.prompt.toLowerCase();
  const sections: string[] = [];
  const suggestedNextActions: Array<{
    action: string;
    requiresHumanApproval: true;
    reason: string;
  }> = [];

  if (promptLower.includes('document') || promptLower.includes('missing') || promptLower.includes('summary')) {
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
      suggestedNextActions.push({
        action: 'SEND_DOCUMENT_REQUEST',
        requiresHumanApproval: true,
        reason: `Request ${missingChecklistDocs.length} missing checklist document(s) from client portal.`,
      });
    }
  }

  if (promptLower.includes('reconcil') || promptLower.includes('mismatch') || promptLower.includes('gst')) {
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

  if (promptLower.includes('finding') || promptLower.includes('risk') || promptLower.includes('audit') || sections.length === 0) {
    const openFindings = findings.filter((f) =>
      ['AI_DETECTED', 'PENDING_REVIEW', 'ESCALATED'].includes(f.status),
    );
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
    if (openFindings.length > 0) {
      suggestedNextActions.push({
        action: 'REVIEW_AI_FINDINGS',
        requiresHumanApproval: true,
        reason: `${openFindings.length} finding(s) require qualified CA verification before confirmation.`,
      });
    }
  }

  if (promptLower.includes('task') || promptLower.includes('calendar') || promptLower.includes('deadline') || promptLower.includes('next')) {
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
