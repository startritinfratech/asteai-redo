-- Migration: 030_fk_indexes.sql
-- Indexes for foreign keys that are filtered or joined on, or cascade from large parent
-- tables, and had no index leading with the column (found by BUG_AUDIT_REPORT.md, P2-5).
-- Audit-only columns (*_by, reviewed_by, ...) are left unindexed on purpose.
-- Runs inside a transaction (packages/db/migrate.mjs), so no CONCURRENTLY.

-- Chat: a user's sent messages; user deletion cascades through sender_id.
CREATE INDEX IF NOT EXISTS idx_messages_sender ON messages (sender_id);

-- Escrow and invoices: per-contract / per-milestone lookups.
CREATE INDEX IF NOT EXISTS idx_escrow_payments_contract ON escrow_payments (contract_id);
CREATE INDEX IF NOT EXISTS idx_invoices_milestone ON invoices (milestone_id) WHERE milestone_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_disputes_project ON disputes (project_id) WHERE project_id IS NOT NULL;

-- Tenant scoping on hiring and marketplace tables.
CREATE INDEX IF NOT EXISTS idx_applications_tenant ON applications (tenant_id);
CREATE INDEX IF NOT EXISTS idx_projects_tenant ON projects (tenant_id) WHERE tenant_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_contracts_tenant ON contracts (tenant_id) WHERE tenant_id IS NOT NULL;

-- Scorecards per application (pipeline and review screens).
CREATE INDEX IF NOT EXISTS idx_scorecards_application ON scorecards (application_id);

-- Gigs: orders per service.
CREATE INDEX IF NOT EXISTS idx_gig_orders_service ON gig_orders (service_id);

-- Support queue: tickets assigned to an agent.
CREATE INDEX IF NOT EXISTS idx_support_tickets_assignee ON support_tickets (assignee_id) WHERE assignee_id IS NOT NULL;

-- Time tracking (029): an expert's entries and logs.
CREATE INDEX IF NOT EXISTS idx_time_entries_expert ON time_entries (expert_id);
CREATE INDEX IF NOT EXISTS idx_work_logs_expert ON work_logs (expert_id);
