import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from '@playwright/test';

async function signOut(page: Page) {
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login/);
}

async function signIn(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByPlaceholder('ca@firm.in').fill(email);
  await page.locator('input[type="password"]').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  await expect(page).not.toHaveURL(/\/login/);
}

test.describe.serial('AccuPilot AI Full Multi-Tenant & Role-Based Browser E2E Suite', () => {
  const officeAEmail = 'ownerA@apexaudit.in';
  const officeBEmail = 'ownerB@zenithca.in';
  const empEmail = 'emp1@apexaudit.in';
  const clientPortalEmail = 'portal@sharmatraders.in';
  const commonPassword = 'Password123!';
  let csvFilePath = '';

  test.beforeAll(async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'accupilot-e2e-files-'));
    csvFilePath = path.join(tmpDir, 'sales-register-e2e.csv');
    await fs.writeFile(
      csvFilePath,
      [
        'Invoice Number,Invoice Date,Vendor Name,GSTIN,Taxable Value,CGST,SGST,IGST,Total Amount',
        'INV-E2E-001,2025-04-10,Sharma Traders,27ABCDE1234F1Z5,10000,900,900,0,11800',
        'INV-E2E-002,2025-04-12,Sharma Traders,27ABCDE1234F1Z5,5000,450,450,0,5900',
      ].join('\n'),
      'utf8',
    );
  });

  test('1. CA Office A registration, logout/login, clients, employee permissions/assignments & client portal provisioning', async ({
    page,
  }) => {
    // Register Office A
    await page.goto('/register');
    await page.getByPlaceholder('Shah & Associates, Chartered Accountants').fill('Apex Audit LLP');
    await page.getByPlaceholder('CA Rajesh Shah').fill('CA Vikram Mehta');
    const inputs = page.locator('form input');
    await inputs.nth(2).fill(officeAEmail);
    await inputs.nth(3).fill(commonPassword);
    await page.getByRole('button', { name: 'Create Private Office' }).click();

    await expect(page).toHaveURL(/\/dashboard/);
    await expect(page.getByText('Apex Audit LLP')).toBeVisible();

    // Logout & Login back
    await signOut(page);
    await signIn(page, officeAEmail, commonPassword);
    await expect(page).toHaveURL(/\/dashboard/);

    // Create Client A (Sharma Traders) and Client B (Verma Exports)
    await page.goto('/clients');
    await page.getByRole('button', { name: 'Add Client' }).click();
    await page.getByPlaceholder('Client Contact Name').fill('Rohan Sharma');
    await page.getByPlaceholder('Business / Entity Name').fill('Sharma Traders');
    await page.getByPlaceholder('PAN (encrypted at rest)').fill('ABCDE1234F');
    await page.getByPlaceholder('GSTIN (optional)').fill('27ABCDE1234F1Z5');
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByText('Sharma Traders')).toBeVisible();
    await expect(page.getByText('******234F')).toBeVisible();

    await page.getByRole('button', { name: 'Add Client' }).click();
    await page.getByPlaceholder('Client Contact Name').fill('Anil Verma');
    await page.getByPlaceholder('Business / Entity Name').fill('Verma Exports');
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByText('Verma Exports')).toBeVisible();

    // Provision Client Portal for Sharma Traders
    const sharmaRow = page.locator('tr', { hasText: 'Sharma Traders' });
    await sharmaRow.getByRole('button', { name: 'Portal' }).click();
    await page.getByPlaceholder('Client Portal Email').fill(clientPortalEmail);
    await page.getByPlaceholder('Initial Password (min 8 chars)').fill(commonPassword);
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByText(/Client portal access created/i)).toBeVisible();

    // Invite Employee 1, assign ONLY Sharma Traders, grant permissions, and accept invite
    await page.goto('/employees');
    await page.getByRole('button', { name: 'Invite Employee' }).click();
    await page.getByPlaceholder('Full Name').fill('Priya Nair');
    await page.getByPlaceholder('Email').fill(empEmail);
    await page.getByPlaceholder('Designation (e.g., Audit Associate)').fill('Senior Associate');
    await page.getByRole('button', { name: 'Create Invite' }).click();

    const bannerText = await page.getByText(/Dev Invite Token:/).textContent();
    expect(bannerText).toBeTruthy();
    const inviteToken = bannerText!.split('Dev Invite Token:')[1].trim();

    // Assign ONLY Sharma Traders to Priya Nair
    const empRow = page.locator('tr', { hasText: 'Priya Nair' });
    await empRow.getByRole('button', { name: 'Clients' }).click();
    await page.locator('label', { hasText: 'Sharma Traders' }).locator('input[type="checkbox"]').check();
    await page.getByRole('button', { name: 'Save Assignments' }).click();
    await expect(page.getByText(/Updated client assignments/i)).toBeVisible();

    // Accept invite as Employee 1
    await signOut(page);
    await page.goto('/accept-invite');
    const acceptInputs = page.locator('form input');
    await acceptInputs.nth(0).fill(inviteToken);
    await acceptInputs.nth(2).fill(commonPassword);
    await page.getByRole('button', { name: 'Activate Account' }).click();
    await expect(page).toHaveURL(/\/dashboard/);

    // Verify Employee 1 ONLY sees Sharma Traders and NOT Verma Exports
    await page.goto('/clients');
    await expect(page.getByText('Sharma Traders')).toBeVisible();
    await expect(page.getByText('Verma Exports')).toHaveCount(0);

    // Log in as Client Portal user and confirm portal isolation
    await signOut(page);
    await signIn(page, clientPortalEmail, commonPassword);
    await expect(page).toHaveURL(/\/portal/);
    await expect(page.getByText('Sharma Traders')).toBeVisible();
    await page.goto('/employees');
    await expect(page).not.toHaveURL(/\/employees/);
  });

  test('2. Office A documents, extraction, Phase 4-7 modules navigation & AI Assistant scoping', async ({
    page,
  }) => {
    await signIn(page, officeAEmail, commonPassword);
    await expect(page).toHaveURL(/\/dashboard/);

    // Upload CSV document for Sharma Traders
    await page.goto('/documents');
    await page.getByRole('button', { name: 'Upload Files' }).click();
    await page.locator('input[type="file"]').setInputFiles(csvFilePath);
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByText('sales-register-e2e.csv')).toBeVisible();

    // Run extraction via Python document-service and inspect extracted fields
    await page.goto('/extractions');
    await page.getByRole('button', { name: 'Run Extraction' }).click();
    await expect(page.getByText(/INV-E2E-001|sales-register-e2e\.csv/i).first()).toBeVisible();

    // Tasks
    await page.goto('/tasks');
    await expect(page.getByRole('heading', { name: 'Task Management' })).toBeVisible();
    await page.getByRole('button', { name: 'New Task' }).click();
    await page.getByPlaceholder('Task title').fill('Verify Sharma GST Invoices');
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByText('Verify Sharma GST Invoices')).toBeVisible();

    // Reminders
    await page.goto('/reminders');
    await expect(page.getByRole('heading', { name: /Reminders/i })).toBeVisible();

    // Audit Engine workspace creation
    await page.goto('/audit');
    await page.getByRole('button', { name: /New Audit Workspace/i }).click();
    await page.getByPlaceholder('Audit Workspace Title').fill('FY 2025-26 Statutory Prep');
    await page.locator('form textarea').fill('Full year statutory preparation and ledger reconciliation');
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByText('FY 2025-26 Statutory Prep').first()).toBeVisible();

    // GST Assistant, ITR Assistant, Bank Recon, Reports, Compliance Calendar pages load cleanly
    for (const [routePath, headingRegex] of [
      ['/gst', /GST Assistant/i],
      ['/itr', /ITR Assistant/i],
      ['/bank-reconciliation', /Bank Reconciliation/i],
      ['/reports', /Reports/i],
      ['/calendar', /Compliance Calendar/i],
    ] as const) {
      await page.goto(routePath);
      await expect(page.getByRole('heading', { name: headingRegex })).toBeVisible();
    }

    // AI Assistant scoped query
    await page.goto('/ai-assistant');
    await expect(page.getByText(/Local deterministic AI assistant active/i)).toBeVisible();
    await page
      .getByPlaceholder(/Ask about missing documents/i)
      .fill('Summarize documents and pending tasks');
    await page.getByRole('button', { name: /Ask Scoped Assistant/i }).click();
    await expect(page.getByText(/AI-Generated Suggestion/i).first()).toBeVisible();
    await expect(page.getByText(/sales-register-e2e\.csv/i).first()).toBeVisible();

    // Office Settings displays Subscription Quota panel
    await page.goto('/settings');
    await expect(page.getByText(/Subscription Plan & Resource Quotas/i)).toBeVisible();
    await expect(page.getByText('NOT_CONFIGURED_MANUAL_ADMIN')).toBeVisible();
  });

  test('3. Multi-tenant Office B isolation, Super Admin controls, subscription limits & break-glass support flow', async ({
    page,
  }) => {
    // Register Office B and verify it sees zero data from Office A
    await page.goto('/register');
    await page.getByPlaceholder('Shah & Associates, Chartered Accountants').fill('Zenith CA Firm');
    await page.getByPlaceholder('CA Rajesh Shah').fill('CA Meera Patel');
    const inputs = page.locator('form input');
    await inputs.nth(2).fill(officeBEmail);
    await inputs.nth(3).fill(commonPassword);
    await page.getByRole('button', { name: 'Create Private Office' }).click();
    await expect(page).toHaveURL(/\/dashboard/);

    await page.goto('/clients');
    await expect(page.getByText('Sharma Traders')).toHaveCount(0);
    await expect(page.getByText('Verma Exports')).toHaveCount(0);

    // Sign in as Super Admin -> /super-admin
    await signOut(page);
    await signIn(page, 'superadmin@accupilot.local', 'SuperAdmin123!');
    await expect(page).toHaveURL(/\/super-admin/);
    await expect(page.getByText('Super Admin Platform Control Center')).toBeVisible();
    await expect(page.getByText('Apex Audit LLP', { exact: true })).toBeVisible();
    await expect(page.getByText('Zenith CA Firm', { exact: true })).toBeVisible();
    await expect(page.getByText('NOT_CONFIGURED_MANUAL_ADMIN')).toBeVisible();

    // Tighten Apex Audit LLP client limit to 2 (already at 2 active clients)
    const apexRow = page.locator('tr', { hasText: 'Apex Audit LLP' });
    await apexRow.getByRole('button', { name: 'Manage Plan' }).click();
    await page.locator('form').filter({ hasText: 'Edit Subscription' }).locator('input[type="number"]').nth(1).fill('2');
    await page.getByRole('button', { name: 'Save Subscription Changes' }).click();
    await expect(page.getByText(/Subscription updated for Apex Audit LLP/i)).toBeVisible();

    // Submit break-glass METADATA_ONLY request for Apex Audit LLP
    const reqForm = page.locator('form', { hasText: 'Request Audited Break-Glass Support Access' });
    await reqForm.locator('select').first().selectOption({ label: 'Apex Audit LLP (ownera@apexaudit.in)' });
    await reqForm.getByPlaceholder('Diagnostic check for failed extraction').fill('E2E Break-Glass Check');
    await reqForm.getByPlaceholder('Explain exact troubleshooting scope').fill('Verify storage metadata count');
    await reqForm.getByRole('button', { name: 'Submit Break-Glass Request' }).click();
    await expect(page.getByText(/Access remains blocked until CA Owner explicitly approves/i)).toBeVisible();

    // Unapproved inspect is denied
    await page.getByRole('button', { name: 'Inspect Authorized Metadata' }).first().click();
    await expect(page.getByText(/CA Owner approval is required/i)).toBeVisible();

    // Log in as Office A CA Owner: verify subscription limit blocks 3rd client, then approve break-glass request
    await signOut(page);
    await signIn(page, officeAEmail, commonPassword);
    await page.goto('/clients');
    await page.getByRole('button', { name: 'Add Client' }).click();
    await page.getByPlaceholder('Client Contact Name').fill('Blocked Client');
    await page.getByPlaceholder('Business / Entity Name').fill('Quota Exceeded Ltd');
    await page.locator('form button[type="submit"]').click();
    await expect(page.getByText(/Subscription client limit reached/i)).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();

    await page.goto('/support');
    await expect(page.getByText('E2E Break-Glass Check')).toBeVisible();
    await page.getByRole('button', { name: 'Approve Scoped Access' }).click();
    await expect(page.getByText(/Support access grant approved/i)).toBeVisible();

    // Super Admin inspects metadata successfully
    await signOut(page);
    await signIn(page, 'superadmin@accupilot.local', 'SuperAdmin123!');
    await expect(page).toHaveURL(/\/super-admin/);
    await page.getByRole('button', { name: 'Inspect Authorized Metadata' }).first().click();
    await expect(page.getByText(/private financial documents, client records/i)).toBeVisible();

    // Office A CA Owner revokes immediately -> Super Admin inspection blocked
    await signOut(page);
    await signIn(page, officeAEmail, commonPassword);
    await page.goto('/support');
    await page.getByRole('button', { name: 'Revoke Access Immediately' }).click();
    await expect(page.getByText(/immediately revoked/i)).toBeVisible();

    await signOut(page);
    await signIn(page, 'superadmin@accupilot.local', 'SuperAdmin123!');
    await page.getByRole('button', { name: 'Inspect Authorized Metadata' }).first().click();
    await expect(page.getByText(/revoked by CA Owner/i)).toBeVisible();
  });
});
