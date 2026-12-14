-- Widget opens with a choice of guided questions, booking or a person.
ALTER TABLE "ChatBot" ADD COLUMN "startMenuEnabled" BOOLEAN NOT NULL DEFAULT true;
