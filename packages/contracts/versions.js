const identity = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const relativePath = (value) =>
  typeof value === "string" &&
  value.length > 0 &&
  !value.includes("\\") &&
  !value.startsWith("/") &&
  !/^[A-Za-z]:/.test(value) &&
  !value.split("/").some((part) => ["", ".", ".."].includes(part));

export function parseVersions(data, groups) {
  const fail = (reason) => {
    throw new Error(`versions.yaml: ${reason}`);
  };
  const mapping = (value) =>
    value !== null && typeof value === "object" && !Array.isArray(value);
  if (!mapping(data)) fail("expected a mapping");
  if (
    Object.keys(data).some(
      (key) =>
        !["schema_version", "product", "versions", "archived_assets"].includes(
          key,
        ),
    ) ||
    data.schema_version !== "1.0" ||
    typeof data.product !== "string" ||
    !identity.test(data.product) ||
    !Array.isArray(data.versions)
  )
    fail("invalid manifest fields");
  const ids = new Set();
  const orders = new Set();
  const memberships = new Set();
  for (const version of data.versions) {
    if (
      !mapping(version) ||
      Object.keys(version).some(
        (key) =>
          ![
            "id",
            "name",
            "order",
            "groups",
            "primary_group",
            "primary_image",
          ].includes(key),
      ) ||
      typeof version.id !== "string" ||
      !identity.test(version.id) ||
      typeof version.name !== "string" ||
      !version.name.trim() ||
      !Number.isSafeInteger(version.order) ||
      version.order < 0 ||
      !Array.isArray(version.groups) ||
      !version.groups.length ||
      version.groups.some(
        (id) => typeof id !== "string" || !identity.test(id),
      ) ||
      !version.groups.includes(version.primary_group) ||
      ("primary_image" in version &&
        (!relativePath(version.primary_image) ||
          !version.primary_image.startsWith("preview/")))
    )
      fail("invalid version fields, membership, or primary reference");
    if (ids.has(version.id) || orders.has(version.order))
      fail("version IDs and orders must be unique");
    ids.add(version.id);
    orders.add(version.order);
    for (const id of version.groups) {
      if (memberships.has(id))
        fail(`group ${id} belongs to more than one version`);
      memberships.add(id);
    }
  }
  if (
    "archived_assets" in data &&
    (!Array.isArray(data.archived_assets) ||
      data.archived_assets.some(
        (asset) =>
          !relativePath(asset) ||
          !asset.startsWith("export/") ||
          !asset.toLowerCase().endsWith(".stl"),
      ) ||
      new Set(data.archived_assets).size !== data.archived_assets.length)
  )
    fail("archived_assets must be unique product-local STL paths");
  const result = structuredClone(data);
  if (groups) {
    const byId = new Map(groups.map((group) => [group.id, group]));
    if (byId.size !== groups.length) fail("group IDs must be unique");
    const owners = new Map();
    for (const version of result.versions) {
      for (const id of version.groups) {
        const group = byId.get(id);
        if (!group) fail(`unknown group ${id}`);
        if (group.revision !== version.id)
          fail(`group ${id} revision must equal ${version.id}`);
        if (id === version.primary_group && group.kind === "coupon")
          fail(`primary group ${id} cannot be a coupon`);
        if (
          !relativePath(group.package) ||
          !group.package.startsWith(`package/${version.id}/`) ||
          !group.package.split("/").at(-1).includes(version.id)
        )
          fail(`group ${id} package must be owned and named by ${version.id}`);
        for (const mesh of group.parts.flatMap((part) => part.meshes)) {
          if (
            !relativePath(mesh.asset) ||
            !mesh.asset.startsWith(`export/stl/${version.id}/`) ||
            !mesh.asset.split("/").at(-1).includes(version.id) ||
            !mesh.asset.toLowerCase().endsWith(".stl")
          )
            fail(`mesh ${mesh.asset} must be owned and named by ${version.id}`);
          const owner = owners.get(mesh.asset);
          if (owner && owner !== version.id)
            fail(`mesh ${mesh.asset} has multiple version owners`);
          if (result.archived_assets?.includes(mesh.asset))
            fail(`owned mesh ${mesh.asset} cannot be archived`);
          owners.set(mesh.asset, version.id);
        }
      }
    }
    for (const group of groups)
      if (!memberships.has(group.id))
        fail(`group ${group.id} has no version membership`);
  }
  return result;
}

export function resolveVersions(manifest, groups) {
  return parseVersions(manifest, groups).versions.sort(
    (a, b) => b.order - a.order,
  );
}
