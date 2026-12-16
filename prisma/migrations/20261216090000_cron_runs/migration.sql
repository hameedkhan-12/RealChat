-- CreateTable
CREATE TABLE "CronRun" (
    "name" TEXT NOT NULL,
    "lastStartedAt" TIMESTAMP(3) NOT NULL,
    "lastFinishedAt" TIMESTAMP(3),
    "lastOk" BOOLEAN NOT NULL DEFAULT false,
    "lastError" TEXT,
    "lastDurationMs" INTEGER,
    "lastResult" JSONB,
    "okCount" INTEGER NOT NULL DEFAULT 0,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "CronRun_pkey" PRIMARY KEY ("name")
);

