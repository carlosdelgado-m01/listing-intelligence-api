-- CreateSchema
CREATE SCHEMA IF NOT EXISTS "public";

-- CreateEnum
CREATE TYPE "ListingIntent" AS ENUM ('SALE', 'RENT');

-- CreateEnum
CREATE TYPE "ListingType" AS ENUM ('SINGLE_FAMILY', 'CONDO', 'TOWNHOUSE', 'APARTMENT');

-- CreateEnum
CREATE TYPE "ListingStatus" AS ENUM ('ACTIVE', 'PENDING', 'CLOSED', 'WITHDRAWN');

-- CreateEnum
CREATE TYPE "IngestEventKind" AS ENUM ('CREATED', 'PRICE_CHANGED', 'STATUS_CHANGED', 'WITHDRAWN', 'UPDATED');

-- CreateTable
CREATE TABLE "Listing" (
    "id" TEXT NOT NULL,
    "mlsId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "city" TEXT NOT NULL,
    "community" TEXT,
    "intent" "ListingIntent" NOT NULL,
    "type" "ListingType" NOT NULL,
    "status" "ListingStatus" NOT NULL,
    "price" INTEGER NOT NULL,
    "originalPrice" INTEGER,
    "beds" INTEGER NOT NULL,
    "baths" DOUBLE PRECISION NOT NULL,
    "sqft" INTEGER NOT NULL,
    "daysOnMarket" INTEGER NOT NULL,
    "photoPath" TEXT NOT NULL,
    "contentHash" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Listing_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiKey" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "prefix" TEXT NOT NULL,
    "keyHash" TEXT NOT NULL,
    "scopes" TEXT[],
    "expiresAt" TIMESTAMP(3),
    "revokedAt" TIMESTAMP(3),
    "lastUsedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ApiKey_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "IngestEvent" (
    "id" TEXT NOT NULL,
    "mlsId" TEXT NOT NULL,
    "kind" "IngestEventKind" NOT NULL,
    "detail" JSONB NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "IngestEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "Listing_mlsId_key" ON "Listing"("mlsId");

-- CreateIndex
CREATE INDEX "Listing_city_intent_type_beds_idx" ON "Listing"("city", "intent", "type", "beds");

-- CreateIndex
CREATE INDEX "Listing_status_idx" ON "Listing"("status");

-- CreateIndex
CREATE INDEX "Listing_price_idx" ON "Listing"("price");

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_prefix_key" ON "ApiKey"("prefix");

-- CreateIndex
CREATE UNIQUE INDEX "ApiKey_keyHash_key" ON "ApiKey"("keyHash");

-- CreateIndex
CREATE INDEX "IngestEvent_mlsId_idx" ON "IngestEvent"("mlsId");

