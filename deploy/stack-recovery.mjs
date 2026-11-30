const APPLICATION_SERVICES = ["api", "web"];

export function containerSnapshot(info, id, running, networks) {
  const imageId = typeof info.Image === "string" ? info.Image : "";
  const image =
    typeof info.Config?.Image === "string" && info.Config.Image
      ? info.Config.Image
      : imageId;
  const endpoints = {};
  for (const name of [...networks].sort()) {
    const endpoint = info.NetworkSettings?.Networks?.[name];
    endpoints[name] = {
      networkId:
        typeof endpoint?.NetworkID === "string" ? endpoint.NetworkID : "",
      endpointId:
        typeof endpoint?.EndpointID === "string" ? endpoint.EndpointID : "",
      ip: typeof endpoint?.IPAddress === "string" ? endpoint.IPAddress : "",
      ipv6:
        typeof endpoint?.GlobalIPv6Address === "string"
          ? endpoint.GlobalIPv6Address
          : "",
    };
  }
  return {
    id: typeof info.Id === "string" && info.Id ? info.Id : id,
    image,
    imageId,
    startedAt:
      typeof info.State?.StartedAt === "string" ? info.State.StartedAt : "",
    running,
    health:
      typeof info.State?.Health?.Status === "string"
        ? info.State.Health.Status
        : "",
    networks: [...networks].sort(),
    endpoints,
  };
}

export function containerReplaced(before, after) {
  if (!before && !after) return false;
  if (!before || !after) return true;
  return (
    before.id !== after.id ||
    (before.imageId ?? before.image ?? "") !==
      (after.imageId ?? after.image ?? "")
  );
}

export function containerRestarted(before, after) {
  return Boolean(
    before &&
    after &&
    before.id === after.id &&
    before.startedAt !== after.startedAt,
  );
}

export function containerEndpointsChanged(before, after) {
  if (!before && !after) return false;
  if (!before || !after) return true;
  const leftNets = [...(before.networks || [])].sort();
  const rightNets = [...(after.networks || [])].sort();
  if (JSON.stringify(leftNets) !== JSON.stringify(rightNets)) return true;
  if (Array.isArray(before.endpoints) || Array.isArray(after.endpoints)) {
    return (
      JSON.stringify(before.endpoints ?? null) !==
      JSON.stringify(after.endpoints ?? null)
    );
  }
  const leftEps = before.endpoints || {};
  const rightEps = after.endpoints || {};
  const keys = [
    ...new Set([
      ...leftNets,
      ...Object.keys(leftEps),
      ...Object.keys(rightEps),
    ]),
  ].sort();
  return keys.some((net) => {
    const a = leftEps[net] || {};
    const b = rightEps[net] || {};
    return (
      (a.ip || "") !== (b.ip || "") ||
      (a.endpointId || "") !== (b.endpointId || "") ||
      (a.networkId || "") !== (b.networkId || "") ||
      (a.ipv6 || "") !== (b.ipv6 || "")
    );
  });
}

export function containerHealthDegraded(before, after) {
  if (!before && !after) return false;
  if (!before || !after) return true;
  if (before.running && !after.running) return true;
  const prevHealth = before.health || "";
  if (!prevHealth) return false;
  const nextHealth = after.health || "";
  if (prevHealth === "healthy") return nextHealth !== "healthy";
  if (prevHealth === "starting") return nextHealth === "unhealthy";
  return false;
}

export function hasContainerEvidence(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    return false;
  }
  return ["db", ...APPLICATION_SERVICES].every((service) => {
    const entry = snapshot.containers?.[service];
    return (
      entry === null ||
      (Boolean(entry) &&
        typeof entry === "object" &&
        !Array.isArray(entry) &&
        typeof entry.id === "string" &&
        entry.id.length > 0 &&
        typeof entry.image === "string" &&
        entry.image.length > 0 &&
        typeof entry.startedAt === "string" &&
        typeof entry.running === "boolean" &&
        Array.isArray(entry.networks))
    );
  });
}

export function stacksUnchanged(beforeLive, afterLive) {
  if (!hasContainerEvidence(beforeLive) || !hasContainerEvidence(afterLive)) {
    return false;
  }
  return ["db", ...APPLICATION_SERVICES].every((service) => {
    const before = beforeLive.containers[service];
    const after = afterLive.containers[service];
    return (
      !containerReplaced(before, after) &&
      !containerEndpointsChanged(before, after) &&
      !containerHealthDegraded(before, after)
    );
  });
}

function expectedNetworks(project, segregated, service) {
  if (!segregated) return [project + "_default"];
  if (service === "db") return [project + "_internal"];
  if (service === "web") return [project + "_proxy"];
  return [project + "_internal", project + "_proxy"];
}

function matchesNetworks(observed, expected) {
  return JSON.stringify([...observed].sort()) === JSON.stringify(expected);
}

function serviceAffected(before, after, expected) {
  return (
    containerReplaced(before, after) ||
    containerEndpointsChanged(before, after) ||
    containerHealthDegraded(before, after) ||
    !after?.running ||
    after?.health === "unhealthy" ||
    !matchesNetworks(after.networks, expected) ||
    !matchesNetworks(before?.networks || [], expected)
  );
}

export function planStackRecovery(config, segregated, before, after) {
  const networksFor = (service) =>
    expectedNetworks(config.name, segregated, service);
  const hasEvidence =
    hasContainerEvidence(before) && hasContainerEvidence(after);
  const topology = segregated ? "segregated" : "default";
  const dbAfter = after?.containers?.db;
  const moveDbBack =
    !after ||
    after.hasDb === false ||
    after.dbRunning === false ||
    dbAfter?.health === "unhealthy" ||
    (Array.isArray(after.dbNetworks)
      ? !matchesNetworks(after.dbNetworks, networksFor("db"))
      : after.topology !== topology) ||
    (hasEvidence &&
      (containerReplaced(before.containers.db, dbAfter) ||
        containerEndpointsChanged(before.containers.db, dbAfter) ||
        containerHealthDegraded(before.containers.db, dbAfter) ||
        !matchesNetworks(dbAfter.networks, networksFor("db"))));

  if (moveDbBack || !hasEvidence)
    return { moveDbBack, restoreServices: APPLICATION_SERVICES };

  const restoreServices = APPLICATION_SERVICES.filter(
    (service) =>
      serviceAffected(
        before.containers[service],
        after.containers[service],
        networksFor(service),
      ) ||
      (service === "web" &&
        segregated &&
        after.webProxyIp !== config.services.web.networks.proxy.ipv4_address),
  );
  return { moveDbBack, restoreServices };
}
