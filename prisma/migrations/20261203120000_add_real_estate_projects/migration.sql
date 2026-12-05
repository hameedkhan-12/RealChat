-- P1.1: domain-scoped real-estate projects, project-approved knowledge,
-- project association on conversations, configurable qualification mapping and
-- a structured (agent-editable) lead qualification projection.
--
-- Deliberately no inventory, units, payment plans, deposits or accounting.

-- CreateEnum
CREATE TYPE "RealEstateProjectType" AS ENUM ('RESIDENTIAL', 'COMMERCIAL', 'MIXED_USE', 'LAND');

-- CreateEnum
CREATE TYPE "RealEstateProjectStatus" AS ENUM ('DRAFT', 'ACTIVE', 'ARCHIVED');

-- CreateEnum
CREATE TYPE "FlowStepQualificationField" AS ENUM ('NONE', 'PROJECT', 'PROPERTY_TYPE', 'BUDGET', 'PURPOSE', 'TIMELINE', 'CONTACT_PREFERENCE');

-- CreateEnum
CREATE TYPE "LeadQualificationStatus" AS ENUM ('NEW', 'IN_PROGRESS', 'QUALIFIED', 'CONTACTED', 'CLOSED');

-- AlterTable
ALTER TABLE "FlowStep" ADD COLUMN "qualificationField" "FlowStepQualificationField" NOT NULL DEFAULT 'NONE';

-- CreateTable
CREATE TABLE "RealEstateProject" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "domainId" UUID NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "type" "RealEstateProjectType" NOT NULL DEFAULT 'RESIDENTIAL',
    "status" "RealEstateProjectStatus" NOT NULL DEFAULT 'DRAFT',
    "isPublic" BOOLEAN NOT NULL DEFAULT true,
    "city" TEXT,
    "location" TEXT,
    "description" TEXT,
    "priceFrom" TEXT,
    "currency" TEXT,
    "aliases" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "RealEstateProject_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LeadQualification" (
    "id" UUID NOT NULL DEFAULT gen_random_uuid(),
    "roomId" UUID NOT NULL,
    "domainId" UUID NOT NULL,
    "propertyType" TEXT,
    "budget" TEXT,
    "purpose" TEXT,
    "timeline" TEXT,
    "contactPreference" TEXT,
    "status" "LeadQualificationStatus" NOT NULL DEFAULT 'NEW',
    "notes" TEXT,
    "updatedByUserId" UUID,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "LeadQualification_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "RealEstateProject_domainId_slug_key" ON "RealEstateProject"("domainId", "slug");

-- CreateIndex
CREATE INDEX "RealEstateProject_domainId_idx" ON "RealEstateProject"("domainId");

-- CreateIndex
CREATE INDEX "RealEstateProject_domainId_status_idx" ON "RealEstateProject"("domainId", "status");

-- CreateIndex
CREATE INDEX "RealEstateProject_domainId_name_idx" ON "RealEstateProject"("domainId", "name");

-- CreateIndex
CREATE UNIQUE INDEX "LeadQualification_roomId_key" ON "LeadQualification"("roomId");

-- CreateIndex
CREATE INDEX "LeadQualification_domainId_idx" ON "LeadQualification"("domainId");

-- CreateIndex
CREATE INDEX "LeadQualification_domainId_status_idx" ON "LeadQualification"("domainId", "status");

-- AlterTable
ALTER TABLE "KnowledgeItem" ADD COLUMN "projectId" UUID;

-- AlterTable
ALTER TABLE "ChatRoom" ADD COLUMN "projectId" UUID;

-- CreateIndex
CREATE INDEX "KnowledgeItem_domainId_projectId_isActive_idx" ON "KnowledgeItem"("domainId", "projectId", "isActive");

-- CreateIndex
CREATE INDEX "ChatRoom_domainId_projectId_idx" ON "ChatRoom"("domainId", "projectId");

-- AddForeignKey
ALTER TABLE "RealEstateProject" ADD CONSTRAINT "RealEstateProject_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "KnowledgeItem" ADD CONSTRAINT "KnowledgeItem_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "RealEstateProject"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ChatRoom" ADD CONSTRAINT "ChatRoom_projectId_fkey" FOREIGN KEY ("projectId") REFERENCES "RealEstateProject"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadQualification" ADD CONSTRAINT "LeadQualification_roomId_fkey" FOREIGN KEY ("roomId") REFERENCES "ChatRoom"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadQualification" ADD CONSTRAINT "LeadQualification_domainId_fkey" FOREIGN KEY ("domainId") REFERENCES "Domain"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "LeadQualification" ADD CONSTRAINT "LeadQualification_updatedByUserId_fkey" FOREIGN KEY ("updatedByUserId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
