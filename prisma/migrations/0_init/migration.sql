-- CreateEnum
CREATE TYPE "UserRole" AS ENUM ('user', 'admin');

-- CreateEnum
CREATE TYPE "TokenRole" AS ENUM ('read', 'write', 'read_link');

-- CreateEnum
CREATE TYPE "TokenScope" AS ENUM ('all', 'collection');

-- CreateEnum
CREATE TYPE "CliSessionStatus" AS ENUM ('pending', 'approved', 'denied', 'collected');

-- CreateEnum
CREATE TYPE "Visibility" AS ENUM ('private', 'public');

-- CreateEnum
CREATE TYPE "ItemKind" AS ENUM ('skill', 'instructions', 'agent', 'mcp');

-- CreateEnum
CREATE TYPE "InstanceStart" AS ENUM ('fresh', 'import');

-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "name" TEXT,
    "email" TEXT,
    "emailVerified" TIMESTAMPTZ(3),
    "role" "UserRole" NOT NULL DEFAULT 'user',
    "canPublish" BOOLEAN NOT NULL DEFAULT false,
    "termsAcceptedAt" TIMESTAMPTZ(3),
    "termsVersion" TEXT,
    "privacyAcceptedAt" TIMESTAMPTZ(3),
    "privacyVersion" TEXT,
    "lastLoginAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Account" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "type" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "providerAccountId" TEXT NOT NULL,
    "providerEmail" TEXT,
    "providerUsername" TEXT,

    CONSTRAINT "Account_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Session" (
    "id" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "expires" TIMESTAMPTZ(3) NOT NULL,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Session_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "VerificationToken" (
    "identifier" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expires" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "VerificationToken_pkey" PRIMARY KEY ("identifier","tokenHash")
);

-- CreateTable
CREATE TABLE "CliSession" (
    "id" TEXT NOT NULL,
    "codeHash" TEXT NOT NULL,
    "codeChallenge" TEXT NOT NULL,
    "machine" TEXT NOT NULL,
    "address" TEXT NOT NULL,
    "requestedRole" "TokenRole" NOT NULL,
    "requestedScope" "TokenScope" NOT NULL,
    "requestedCollectionId" TEXT,
    "requestedDays" INTEGER NOT NULL,
    "status" "CliSessionStatus" NOT NULL DEFAULT 'pending',
    "wrongTries" INTEGER NOT NULL DEFAULT 0,
    "userId" TEXT,
    "apiTokenId" TEXT,
    "token" BYTEA,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "CliSession_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ApiToken" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "lastFour" TEXT NOT NULL,
    "role" "TokenRole" NOT NULL,
    "scope" "TokenScope" NOT NULL,
    "collectionId" TEXT,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "lastUsedAt" TIMESTAMPTZ(3),
    "revokedAt" TIMESTAMPTZ(3),

    CONSTRAINT "ApiToken_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Collection" (
    "id" TEXT NOT NULL,
    "userId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "visibility" "Visibility" NOT NULL DEFAULT 'private',
    "isPersonal" BOOLEAN NOT NULL DEFAULT false,
    "repositoryRoot" BYTEA,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Collection_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Item" (
    "id" TEXT NOT NULL,
    "collectionId" TEXT NOT NULL,
    "kind" "ItemKind" NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "currentVersion" INTEGER NOT NULL,
    "repositoryPath" BYTEA,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "Item_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Version" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "number" INTEGER NOT NULL,
    "size" INTEGER NOT NULL,
    "fileCount" INTEGER NOT NULL,
    "archive" BYTEA NOT NULL,
    "manifest" BYTEA NOT NULL,
    "note" BYTEA,
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "Version_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Instance" (
    "id" TEXT NOT NULL,
    "keyCheck" BYTEA NOT NULL,
    "signupOpen" BOOLEAN NOT NULL,
    "startedAs" "InstanceStart" NOT NULL,
    "readyAt" TIMESTAMPTZ(3),
    "importReport" JSONB,

    CONSTRAINT "Instance_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE INDEX "Account_userId_idx" ON "Account"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "Account_provider_providerAccountId_key" ON "Account"("provider", "providerAccountId");

-- CreateIndex
CREATE UNIQUE INDEX "Session_tokenHash_key" ON "Session"("tokenHash");

-- CreateIndex
CREATE INDEX "Session_userId_idx" ON "Session"("userId");

-- CreateIndex
CREATE INDEX "CliSession_userId_idx" ON "CliSession"("userId");

-- CreateIndex
CREATE INDEX "CliSession_apiTokenId_idx" ON "CliSession"("apiTokenId");

-- CreateIndex
CREATE INDEX "CliSession_expiresAt_idx" ON "CliSession"("expiresAt");

-- CreateIndex
CREATE UNIQUE INDEX "ApiToken_tokenHash_key" ON "ApiToken"("tokenHash");

-- CreateIndex
CREATE INDEX "ApiToken_userId_idx" ON "ApiToken"("userId");

-- CreateIndex
CREATE INDEX "ApiToken_collectionId_idx" ON "ApiToken"("collectionId");

-- CreateIndex
CREATE INDEX "Collection_userId_idx" ON "Collection"("userId");

-- CreateIndex
CREATE INDEX "Item_collectionId_updatedAt_id_idx" ON "Item"("collectionId", "updatedAt" DESC, "id");

-- CreateIndex
CREATE UNIQUE INDEX "Version_itemId_number_key" ON "Version"("itemId", "number");

-- AddForeignKey
ALTER TABLE "Account" ADD CONSTRAINT "Account_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Session" ADD CONSTRAINT "Session_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CliSession" ADD CONSTRAINT "CliSession_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CliSession" ADD CONSTRAINT "CliSession_apiTokenId_fkey" FOREIGN KEY ("apiTokenId") REFERENCES "ApiToken"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApiToken" ADD CONSTRAINT "ApiToken_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ApiToken" ADD CONSTRAINT "ApiToken_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "Collection"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Collection" ADD CONSTRAINT "Collection_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Item" ADD CONSTRAINT "Item_collectionId_fkey" FOREIGN KEY ("collectionId") REFERENCES "Collection"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "Version" ADD CONSTRAINT "Version_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "Item"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- What follows is written by hand: Prisma has no words for it.

-- An address has one spelling, so it can belong to one account only. The characters are the ones that `trim` of JavaScript removes
ALTER TABLE "User" ADD CONSTRAINT "User_email_check" CHECK ("email" <> '' AND "email" = lower(btrim("email",
  U&' \0009\000A\000B\000C\000D\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF')));

-- One Personal per account, and it is never public
CREATE UNIQUE INDEX "Collection_userId_personal_key" ON "Collection"("userId") WHERE "isPersonal";
ALTER TABLE "Collection" ADD CONSTRAINT "Collection_isPersonal_check" CHECK (NOT "isPersonal" OR "visibility" = 'private');

-- A token names a collection exactly when its scope says so. Only a revoked one can outlive its collection
ALTER TABLE "ApiToken" ADD CONSTRAINT "ApiToken_scope_check" CHECK (
  CASE "scope" WHEN 'all' THEN "collectionId" IS NULL ELSE "collectionId" IS NOT NULL OR "revokedAt" IS NOT NULL END);
ALTER TABLE "ApiToken" ADD CONSTRAINT "ApiToken_read_link_check" CHECK ("role" <> 'read_link' OR "scope" = 'collection');

-- A login asks for a machine token, names a collection exactly when its scope says so,
-- has an account once somebody decided, and holds a token only until it is collected
ALTER TABLE "CliSession" ADD CONSTRAINT "CliSession_requestedRole_check" CHECK ("requestedRole" <> 'read_link');
ALTER TABLE "CliSession" ADD CONSTRAINT "CliSession_requestedScope_check" CHECK (("requestedScope" = 'collection') = ("requestedCollectionId" IS NOT NULL));
ALTER TABLE "CliSession" ADD CONSTRAINT "CliSession_userId_check" CHECK (("status" = 'pending') = ("userId" IS NULL));
ALTER TABLE "CliSession" ADD CONSTRAINT "CliSession_token_check" CHECK ("token" IS NULL OR "status" = 'approved');

-- The place of a skill comes from its name
ALTER TABLE "Item" ADD CONSTRAINT "Item_repositoryPath_check" CHECK ("kind" <> 'skill' OR "repositoryPath" IS NULL);

ALTER TABLE "Item" ADD CONSTRAINT "Item_currentVersion_check" CHECK ("currentVersion" >= 1);
ALTER TABLE "Version" ADD CONSTRAINT "Version_number_check" CHECK ("number" >= 1);
ALTER TABLE "Version" ADD CONSTRAINT "Version_size_check" CHECK ("size" >= 0 AND "fileCount" >= 1);

-- One row
ALTER TABLE "Instance" ADD CONSTRAINT "Instance_id_check" CHECK ("id" = 'instance');
