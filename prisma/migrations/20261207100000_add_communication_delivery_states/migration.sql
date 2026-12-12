-- Provider delivery/read states are reported by Cloud API status webhooks.
-- SENT remains "provider accepted the message", not final delivery.
ALTER TYPE "CommunicationDeliveryStatus" ADD VALUE IF NOT EXISTS 'DELIVERED';
ALTER TYPE "CommunicationDeliveryStatus" ADD VALUE IF NOT EXISTS 'READ';
