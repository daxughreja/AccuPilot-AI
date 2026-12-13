export const ALL_PERMISSIONS = [
  'clients.view',
  'clients.create',
  'clients.edit',
  'clients.delete',
  'documents.view',
  'documents.upload',
  'documents.download',
  'documents.delete',
  'tasks.view',
  'tasks.create',
  'tasks.assign',
  'tasks.update',
  'reminders.view',
  'reminders.create',
  'reminders.edit',
  'reminders.delete',
  'reminders.send',
  'reports.view',
  'reports.export',
  'employees.view',
  'settings.manage',
  'audit.view',
  'audit.review',
] as const;

export type PermissionKey = (typeof ALL_PERMISSIONS)[number];

export const PERMISSION_DESCRIPTIONS: Record<PermissionKey, string> = {
  'clients.view': 'View assigned clients',
  'clients.create': 'Create new clients in office',
  'clients.edit': 'Edit assigned client details',
  'clients.delete': 'Archive or delete assigned clients',
  'documents.view': 'View documents of assigned clients',
  'documents.upload': 'Upload documents for assigned clients',
  'documents.download': 'Download documents of assigned clients',
  'documents.delete': 'Archive or delete documents of assigned clients',
  'tasks.view': 'View tasks for assigned clients',
  'tasks.create': 'Create tasks for assigned clients',
  'tasks.assign': 'Assign tasks to office staff',
  'tasks.update': 'Update task status and comments',
  'reminders.view': 'View reminders for assigned clients',
  'reminders.create': 'Create reminders',
  'reminders.edit': 'Edit reminders',
  'reminders.delete': 'Delete reminders',
  'reminders.send': 'Trigger manual reminder delivery',
  'reports.view': 'View office and client reports',
  'reports.export': 'Export reports to PDF or Excel',
  'employees.view': 'View office employees list',
  'settings.manage': 'Manage non-owner office settings',
  'audit.view': 'View AI audit workspaces and findings',
  'audit.review': 'Review and update AI audit findings',
};

export function isValidPermission(value: string): value is PermissionKey {
  return (ALL_PERMISSIONS as readonly string[]).includes(value);
}
