// Programmatic use only: inject approved secure credential delivery; CLI is disabled.
import { pathToFileURL } from "node:url";
import { createOctaUser, strongPassword, type OctaUser } from "./users.js";

export const TEST_PERSONAS: { userId: string; user: OctaUser }[] = [
  { userId: "test-cxo", user: { role: "cxo", displayName: "Test CXO" } },
  {
    userId: "test-cluster",
    user: {
      role: "cluster-head",
      displayName: "Test Cluster Head",
      clusterKey: "hyderabad",
    },
  },
  {
    userId: "test-unithead",
    user: {
      role: "unit-head",
      displayName: "Test Unit Head",
      unitKeys: ["hitech"],
    },
  },
  {
    userId: "test-unituser",
    user: {
      role: "unit-user",
      displayName: "Test Unit User",
      unitKeys: ["hitech"],
    },
  },
  { userId: "test-admin", user: { role: "admin", displayName: "Test Admin" } },
];

export type SecureCredentialDelivery = (credential: {
  userId: string;
  password: string;
  email?: string;
}) => Promise<void>;

export async function seedTestUsers(
  emailDomain?: string,
  deliverCredentials?: SecureCredentialDelivery,
) {
  if (typeof deliverCredentials !== "function")
    throw new Error("secure credential delivery unavailable");
  const out: { userId: string; status: "created" | "exists" }[] = [];
  for (const p of TEST_PERSONAS) {
    const password = strongPassword();
    const user = emailDomain
      ? { ...p.user, email: `${p.userId}@${emailDomain}` }
      : p.user;
    const created = await createOctaUser({ userId: p.userId, password, user });
    if (created) {
      try {
        await deliverCredentials({
          userId: p.userId,
          password,
          ...(user.email ? { email: user.email } : {}),
        });
      } catch {
        // Never expose callback errors: delivery providers may include the credential in them.
        throw new Error(
          `secure credential delivery failed for ${p.userId}; account recovery required`,
        );
      }
    }
    out.push({ userId: p.userId, status: created ? "created" : "exists" });
  }
  return out;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  console.error(
    "Seed CLI disabled: approved secure credential delivery must be wired programmatically.",
  );
  process.exitCode = 1;
}
