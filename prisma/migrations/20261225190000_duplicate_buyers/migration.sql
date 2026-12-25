-- AlterEnum
-- This migration adds more than one value to an enum.
-- With PostgreSQL versions 11 and earlier, this is not possible
-- in a single migration. This can be worked around by creating
-- multiple migrations, each migration adding only one value to
-- the enum.


ALTER TYPE "LeadActivityType" ADD VALUE 'DUPLICATE_FOUND';
ALTER TYPE "LeadActivityType" ADD VALUE 'LEAD_MERGED';

-- AlterTable
ALTER TABLE "ChatBot" ADD COLUMN     "repeatBuyerSameAgent" BOOLEAN NOT NULL DEFAULT true;

-- AlterTable
ALTER TABLE "Customer" ADD COLUMN     "emailKey" TEXT,
ADD COLUMN     "mergedIntoCustomerId" UUID,
ADD COLUMN     "phoneKey" TEXT;

-- AlterTable
ALTER TABLE "Lead" ADD COLUMN     "mergedIntoLeadId" UUID;

-- CreateIndex
CREATE INDEX "Customer_domainId_phoneKey_idx" ON "Customer"("domainId", "phoneKey");

-- CreateIndex
CREATE INDEX "Customer_domainId_emailKey_idx" ON "Customer"("domainId", "emailKey");

-- AddForeignKey
ALTER TABLE "Lead" ADD CONSTRAINT "Lead_mergedIntoLeadId_fkey" FOREIGN KEY ("mergedIntoLeadId") REFERENCES "Lead"("id") ON DELETE SET NULL ON UPDATE CASCADE;


-- Match keys, kept by the database so every writer (widget, WhatsApp, imports,
-- bookings) gets them. Same rules as src/lib/contact-keys.ts.
CREATE OR REPLACE FUNCTION realchat_phone_key(raw TEXT) RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE d TEXT;
BEGIN
  IF raw IS NULL THEN RETURN NULL; END IF;
  d := regexp_replace(raw, '\D', '', 'g');
  IF left(d, 2) = '00' THEN d := substr(d, 3); END IF;
  IF length(d) = 11 AND left(d, 2) = '03' THEN d := '92' || substr(d, 2);
  ELSIF length(d) = 10 AND left(d, 1) = '3' THEN d := '92' || d;
  END IF;
  IF length(d) BETWEEN 8 AND 15 THEN RETURN d; END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION realchat_email_key(raw TEXT) RETURNS TEXT
LANGUAGE plpgsql IMMUTABLE AS $$
DECLARE e TEXT;
BEGIN
  e := lower(btrim(raw));
  IF e ~ '^[^\s@]+@[^\s@]+\.[^\s@]+$' THEN RETURN e; END IF;
  RETURN NULL;
END $$;

CREATE OR REPLACE FUNCTION realchat_customer_match_keys() RETURNS TRIGGER
LANGUAGE plpgsql AS $$
BEGIN
  NEW."phoneKey" := realchat_phone_key(NEW."phone");
  NEW."emailKey" := realchat_email_key(NEW."email");
  RETURN NEW;
END $$;

CREATE TRIGGER "Customer_match_keys"
BEFORE INSERT OR UPDATE OF "phone", "email" ON "Customer"
FOR EACH ROW EXECUTE FUNCTION realchat_customer_match_keys();

UPDATE "Customer" SET "phoneKey" = realchat_phone_key("phone"), "emailKey" = realchat_email_key("email")
WHERE "phone" IS NOT NULL OR "email" IS NOT NULL;
