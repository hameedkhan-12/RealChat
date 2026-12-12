/*
  Warnings:

  - A unique constraint covering the columns `[domainId,weekday,startMinute]` on the table `AvailabilityRule` will be added. If there are existing duplicate values, this will fail.

*/
-- DropIndex
DROP INDEX "AvailabilityRule_domainId_weekday_key";

-- AlterTable
ALTER TABLE "Domain" ADD COLUMN     "availabilityConfigured" BOOLEAN NOT NULL DEFAULT false;

-- CreateIndex
CREATE UNIQUE INDEX "AvailabilityRule_domainId_weekday_startMinute_key" ON "AvailabilityRule"("domainId", "weekday", "startMinute");
