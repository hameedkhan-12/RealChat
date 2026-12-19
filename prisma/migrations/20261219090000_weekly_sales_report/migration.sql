-- AlterEnum
ALTER TYPE "CommunicationEventType" ADD VALUE 'WEEKLY_REPORT';

-- AlterTable
ALTER TABLE "ChatBot" ADD COLUMN     "weeklyReportEnabled" BOOLEAN NOT NULL DEFAULT true;

