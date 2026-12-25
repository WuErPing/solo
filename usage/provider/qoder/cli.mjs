// Use the SDK's account API without creating an agent session or sending a prompt.
import { qodercliAuth, startDaemon } from "@qoder-ai/qoder-agent-sdk";

const daemon = await startDaemon({
  auth: qodercliAuth(),
  pathToQoderCLIExecutable: process.argv[1],
});

function credits(bucket) {
  if (!bucket) return undefined;
  const { used, total, unit } = bucket;
  return { used, total, unit };
}

try {
  const usage = await daemon.getUsageInfo();
  process.stdout.write(JSON.stringify({
    plan: credits(usage?.userQuota),
    addOn: credits(usage?.addOnQuota),
  }));
} finally {
  await daemon.stop();
}
