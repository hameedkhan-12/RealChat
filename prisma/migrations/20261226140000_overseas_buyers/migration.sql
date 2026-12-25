-- CreateEnum
CREATE TYPE "VisitMode" AS ENUM ('SITE', 'VIDEO');

-- AlterTable
ALTER TABLE "Booking" ADD COLUMN     "meetingUrl" TEXT,
ADD COLUMN     "mode" "VisitMode" NOT NULL DEFAULT 'SITE';

-- AlterTable
ALTER TABLE "Domain" ADD COLUMN     "videoMeetingUrl" TEXT,
ADD COLUMN     "videoVisitsEnabled" BOOLEAN NOT NULL DEFAULT false;

-- AlterTable
ALTER TABLE "RealEstateProject" ADD COLUMN     "shareToken" TEXT;

-- CreateTable
CREATE TABLE "ProjectApproval" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "projectId" UUID NOT NULL,
    "title" TEXT NOT NULL,
    "authority" TEXT NOT NULL,
    "reference" TEXT,
    "issuedOn" DATE,
    "documentUrl" TEXT,
    "verifyUrl" TEXT,
    "position" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "ProjectApproval_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProjectApproval_projectId_position_idx" ON "ProjectApproval"("projectId", "position");

-- CreateIndex
CREATE INDEX "ProjectApproval_domainId_idx" ON "ProjectApproval"("domainId");

-- CreateIndex
CREATE UNIQUE INDEX "RealEstateProject_shareToken_key" ON "RealEstateProject"("shareToken");

-- AddForeignKey
ALTER TABLE "ProjectApproval" ADD CONSTRAINT "ProjectApproval_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ProjectApproval" ADD CONSTRAINT "ProjectApproval_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "RealEstateProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;


-- Tenant isolation, as on every tenant table.
ALTER TABLE "ProjectApproval" ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON "ProjectApproval"
  USING ("domainId" = ANY (app_domain_ids()))
  WITH CHECK ("domainId" = ANY (app_domain_ids()));
