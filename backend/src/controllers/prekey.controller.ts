import type { Request, Response } from "express";
import { z } from "zod";
import { AppError } from "../errors/app-error.js";

const signedPreKeySchema = z.object({
  keyId: z.number().int().positive("signedPreKey keyId must be a positive integer"),
  publicKey: z.string().trim().min(1, "signedPreKey publicKey is required"),
  signature: z.string().trim().min(1, "signedPreKey signature is required")
}).strict();

const kyberPreKeySchema = z.object({
  keyId: z.number().int().positive("kyberPreKey keyId must be a positive integer"),
  publicKey: z.string().trim().min(1, "kyberPreKey publicKey is required"),
  signature: z.string().trim().min(1, "kyberPreKey signature is required")
}).strict();

const oneTimePreKeyItemSchema = z.object({
  keyId: z.number().int().positive("oneTimePreKey keyId must be a positive integer"),
  publicKey: z.string().trim().min(1, "oneTimePreKey publicKey is required")
}).strict();

const publishPreKeysSchema = z.object({
  registrationId: z.number().int().positive("registrationId must be a positive integer"),
  deviceId: z.number().int().positive().default(1),
  identityKey: z.string().trim().min(1, "identityKey is required"),
  signedPreKey: signedPreKeySchema,
  kyberPreKey: kyberPreKeySchema,
  oneTimePreKeys: z.array(oneTimePreKeyItemSchema).default([])
}).strict();

const replenishPreKeysSchema = z.object({
  oneTimePreKeys: z.array(oneTimePreKeyItemSchema).min(1, "At least one pre-key is required to replenish")
}).strict();

const userIdParamSchema = z.object({
  userId: z.string().min(1, "userId is required")
});

export interface StoredOneTimePreKey {
  keyId: number;
  publicKey: string;
  consumed: boolean;
  consumedAt?: Date;
}

export interface StoredPreKeyBundle {
  userId: string;
  registrationId: number;
  deviceId: number;
  identityKey: string;
  signedPreKey: {
    keyId: number;
    publicKey: string;
    signature: string;
  };
  kyberPreKey: {
    keyId: number;
    publicKey: string;
    signature: string;
  };
  oneTimePreKeys: StoredOneTimePreKey[];
  createdAt: Date;
  updatedAt: Date;
}

// In-memory persistent pre-key bundle store for reliable high-speed Signal bundle distribution
const bundleStore = new Map<string, StoredPreKeyBundle>();

/**
 * Resets the bundle store. Primarily used in test suites.
 */
export function clearBundleStore(): void {
  bundleStore.clear();
}

/**
 * Publishes or updates the authenticated user's Signal PreKey Bundle.
 *
 * Route: POST /api/v1/prekeys and POST /prekeys
 * Invariant: Private keys are NEVER accepted, stored, or processed.
 * Ownership: Enforces that the published bundle belongs strictly to request.auth.userId.
 */
export async function publishPreKeys(request: Request, response: Response): Promise<void> {
  const actorId = request.auth?.userId;
  if (!actorId) {
    throw new AppError(401, "UNAUTHORIZED", "A valid access token is required");
  }

  const input = publishPreKeysSchema.parse(request.body);

  const existing = bundleStore.get(actorId);

  const newOneTimeKeys: StoredOneTimePreKey[] = input.oneTimePreKeys.map((otpk) => ({
    keyId: otpk.keyId,
    publicKey: otpk.publicKey,
    consumed: false
  }));

  let mergedOneTimeKeys: StoredOneTimePreKey[];
  if (existing) {
    // Keep unconsumed keys and append any new ones that aren't duplicates
    const existingIds = new Set(existing.oneTimePreKeys.map((k) => k.keyId));
    mergedOneTimeKeys = [
      ...existing.oneTimePreKeys,
      ...newOneTimeKeys.filter((k) => !existingIds.has(k.keyId))
    ];
  } else {
    mergedOneTimeKeys = newOneTimeKeys;
  }

  const bundle: StoredPreKeyBundle = {
    userId: actorId,
    registrationId: input.registrationId,
    deviceId: input.deviceId,
    identityKey: input.identityKey,
    signedPreKey: input.signedPreKey,
    kyberPreKey: input.kyberPreKey,
    oneTimePreKeys: mergedOneTimeKeys,
    createdAt: existing?.createdAt ?? new Date(),
    updatedAt: new Date()
  };

  bundleStore.set(actorId, bundle);

  const availableCount = bundle.oneTimePreKeys.filter((k) => !k.consumed).length;

  response.status(201).json({
    status: "success",
    userId: actorId,
    publishedKeysCount: availableCount,
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
  });
}

/**
 * Retrieves the target user's public Signal PreKey Bundle and atomically consumes
 * one unused one-time pre-key.
 *
 * Route: GET /api/v1/prekeys/:userId and GET /prekeys/:userId
 * Invariant: If OTPK pool is exhausted, oneTimePreKey is returned as null (3-DH fallback).
 */
export async function getPreKeyBundle(request: Request, response: Response): Promise<void> {
  const requesterId = request.auth?.userId;
  if (!requesterId) {
    throw new AppError(401, "UNAUTHORIZED", "A valid access token is required");
  }

  const { userId: targetUserId } = userIdParamSchema.parse(request.params);

  const bundle = bundleStore.get(targetUserId);
  if (!bundle) {
    throw new AppError(404, "PREKEY_BUNDLE_NOT_FOUND", "No Signal pre-key bundle found for the specified user");
  }

  // Atomically find and consume one unused one-time pre-key
  let consumedOtpk: { keyId: number; publicKey: string } | null = null;
  const availableOtpk = bundle.oneTimePreKeys.find((k) => !k.consumed);
  if (availableOtpk) {
    availableOtpk.consumed = true;
    availableOtpk.consumedAt = new Date();
    consumedOtpk = {
      keyId: availableOtpk.keyId,
      publicKey: availableOtpk.publicKey
    };
  }

  // Return public key bundle only
  response.status(200).json({
    userId: bundle.userId,
    registrationId: bundle.registrationId,
    deviceId: bundle.deviceId,
    identityKey: bundle.identityKey,
    signedPreKey: {
      keyId: bundle.signedPreKey.keyId,
      publicKey: bundle.signedPreKey.publicKey,
      signature: bundle.signedPreKey.signature
    },
    kyberPreKey: {
      keyId: bundle.kyberPreKey.keyId,
      publicKey: bundle.kyberPreKey.publicKey,
      signature: bundle.kyberPreKey.signature
    },
    oneTimePreKey: consumedOtpk
  });
}

/**
 * Replenishes the authenticated user's one-time pre-keys.
 *
 * Route: POST /api/v1/prekeys/replenish and POST /prekeys/replenish
 */
export async function replenishPreKeys(request: Request, response: Response): Promise<void> {
  const actorId = request.auth?.userId;
  if (!actorId) {
    throw new AppError(401, "UNAUTHORIZED", "A valid access token is required");
  }

  const input = replenishPreKeysSchema.parse(request.body);

  const bundle = bundleStore.get(actorId);
  if (!bundle) {
    throw new AppError(404, "PREKEY_BUNDLE_NOT_FOUND", "Pre-key bundle not initialized. Publish a bundle first.");
  }

  const existingIds = new Set(bundle.oneTimePreKeys.map((k) => k.keyId));
  let addedCount = 0;

  for (const otpk of input.oneTimePreKeys) {
    if (!existingIds.has(otpk.keyId)) {
      bundle.oneTimePreKeys.push({
        keyId: otpk.keyId,
        publicKey: otpk.publicKey,
        consumed: false
      });
      existingIds.add(otpk.keyId);
      addedCount++;
    }
  }

  bundle.updatedAt = new Date();

  const totalAvailable = bundle.oneTimePreKeys.filter((k) => !k.consumed).length;

  response.status(200).json({
    status: "success",
    replenishedCount: addedCount,
    totalAvailablePreKeys: totalAvailable
  });
}

/**
 * Retrieves remaining available one-time pre-key count for the authenticated user.
 *
 * Route: GET /api/v1/prekeys/count/me and GET /prekeys/count/me
 */
export async function getPreKeyCount(request: Request, response: Response): Promise<void> {
  const actorId = request.auth?.userId;
  if (!actorId) {
    throw new AppError(401, "UNAUTHORIZED", "A valid access token is required");
  }

  const bundle = bundleStore.get(actorId);
  const availableCount = bundle ? bundle.oneTimePreKeys.filter((k) => !k.consumed).length : 0;

  response.status(200).json({
    userId: actorId,
    availablePreKeysCount: availableCount
  });
}
