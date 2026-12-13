-- Row-level tenant isolation, staged rollout.
--
-- Policies are ENABLED but not FORCED, so the table owner (the role in
-- DATABASE_URL today) still bypasses them and nothing changes at deploy.
-- They take effect for any non-owner role, such as the `realchat_app`
-- runtime role introduced in a later step. That role sees only rows of the
-- domains listed in the transaction-local setting `app.domain_ids`, which
-- `withTenant()` sets; with the setting absent it sees nothing (fail closed).

CREATE OR REPLACE FUNCTION app_domain_ids() RETURNS uuid[]
LANGUAGE sql STABLE PARALLEL SAFE AS $$
  SELECT COALESCE(NULLIF(current_setting('app.domain_ids', true), ''), '{}')::uuid[]
$$;

ALTER TABLE "Domain" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Domain"
  USING ("id" = ANY (app_domain_ids()))
  WITH CHECK ("id" = ANY (app_domain_ids()));

ALTER TABLE "Channel" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Channel"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "ContactIdentity" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ContactIdentity"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "DomainMember" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "DomainMember"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "ChatBot" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ChatBot"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "FlowStep" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "FlowStep"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "Customer" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Customer"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "ChatRoom" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ChatRoom"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "Booking" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Booking"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "AvailabilityRule" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "AvailabilityRule"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "AvailabilityException" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "AvailabilityException"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "HelpDesk" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "HelpDesk"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "FilterQuestions" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "FilterQuestions"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "KnowledgeItem" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "KnowledgeItem"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "RealEstateProject" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "RealEstateProject"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "LeadQualification" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "LeadQualification"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "Lead" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Lead"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "LeadStageHistory" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "LeadStageHistory"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "LeadFollowUp" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "LeadFollowUp"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "LeadActivity" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "LeadActivity"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "LeadAttribution" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "LeadAttribution"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "LeadConversionEvent" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "LeadConversionEvent"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "CommunicationDelivery" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "CommunicationDelivery"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "WhatsAppConfig" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "WhatsAppConfig"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "DomainInvite" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "DomainInvite"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));

ALTER TABLE "ChatMessage" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ChatMessage"
  USING (EXISTS (SELECT 1 FROM "ChatRoom" r WHERE r."id" = "chatRoomId" AND r."domainId" = ANY (app_domain_ids())))
  WITH CHECK (EXISTS (SELECT 1 FROM "ChatRoom" r WHERE r."id" = "chatRoomId" AND r."domainId" = ANY (app_domain_ids())));

ALTER TABLE "CustomerResponses" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "CustomerResponses"
  USING (EXISTS (SELECT 1 FROM "ChatRoom" r WHERE r."id" = "roomId" AND r."domainId" = ANY (app_domain_ids())))
  WITH CHECK (EXISTS (SELECT 1 FROM "ChatRoom" r WHERE r."id" = "roomId" AND r."domainId" = ANY (app_domain_ids())));

ALTER TABLE "Workspace" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "Workspace"
  USING ("id" IN (SELECT d."workspaceId" FROM "Domain" d WHERE d."id" = ANY (app_domain_ids())))
  WITH CHECK ("id" IN (SELECT d."workspaceId" FROM "Domain" d WHERE d."id" = ANY (app_domain_ids())));

ALTER TABLE "WorkspaceMember" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "WorkspaceMember"
  USING ("workspaceId" IN (SELECT d."workspaceId" FROM "Domain" d WHERE d."id" = ANY (app_domain_ids())))
  WITH CHECK ("workspaceId" IN (SELECT d."workspaceId" FROM "Domain" d WHERE d."id" = ANY (app_domain_ids())));
