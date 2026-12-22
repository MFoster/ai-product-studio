"use client";

import { useCallback, useState } from "react";
import { ImageIcon, RefreshCw } from "lucide-react";
import {
  assetUrl,
  type Asset,
  type GroupPreview,
  type ModelGroup,
} from "@/lib/types";
import { StlViewer } from "./stl-viewer";

export function GroupOverview({
  group,
  preview,
  assets = [],
  issues = [],
  productId,
}: {
  group: ModelGroup;
  preview?: GroupPreview;
  assets?: Asset[];
  issues?: string[];
  productId?: string;
}) {
  const [failed, setFailed] = useState(false);
  const [meshName, setMeshName] = useState(group.parts[0]?.meshes[0]?.asset);
  const mesh = group.parts
    .flatMap((part) => part.meshes)
    .find((mesh) => mesh.asset === meshName);
  const inspected = assets.find(
    (asset) => asset.name === meshName && !asset.missing,
  );
  const layout = preview?.kind === "component-layout";
  const checkImage = useCallback((image: HTMLImageElement | null) => {
    // An SSR image can fail before React attaches its error listener.
    if (image?.complete && !image.naturalWidth) setFailed(true);
  }, []);
  return (
    <section
      className="group-overview"
      aria-label="Group preview"
      data-group={group.id}
    >
      <div className="section-heading">
        <h2>
          <ImageIcon size={17} />
          {layout ? "Component layout" : `${group.name} group preview`}
        </h2>
        {preview && (
          <a
            className="text-link"
            href={assetUrl(preview.image.path)}
            target="_blank"
            rel="noreferrer"
          >
            Open full-size image
          </a>
        )}
      </div>
      {!preview ? (
        <div className="component-inspection">
          <div role="status">
            <p>
              No current saved preview is available. Component inspection below
              is not an assembled product.
            </p>
            {!!issues.length && (
              <ul>
                {issues.map((issue, index) => (
                  <li key={index}>{issue}</li>
                ))}
              </ul>
            )}
            <p>Generate a verified component layout, then refresh:</p>
            <code>
              aps assets preview{" "}
              {productId
                ? `product-line/${productId.split("/")[0]}/variant/${productId.split("/")[1]}/${productId.split("/")[2]}`
                : "PRODUCT"}{" "}
              --group {group.id}
            </code>
          </div>
          <label>
            Inspect component
            <select
              value={meshName}
              onChange={(event) => setMeshName(event.target.value)}
            >
              {group.parts.flatMap((part) =>
                part.meshes.map((mesh) => (
                  <option key={`${part.id}:${mesh.asset}`} value={mesh.asset}>
                    {part.name} ×{part.quantity} · {mesh.material}
                  </option>
                )),
              )}
            </select>
          </label>
          {inspected ? (
            <StlViewer
              key={inspected.path}
              asset={inspected}
              color={
                group.materials.find(
                  (material) => material.id === mesh?.material,
                )?.color
              }
            />
          ) : (
            <p role="alert">
              Component file unavailable. Repair the group references and run
              aps assets inventory.
            </p>
          )}
          <button
            type="button"
            className="text-link"
            onClick={() => window.location.reload()}
          >
            Refresh preview evidence
          </button>
        </div>
      ) : failed ? (
        <div className="stl-placeholder" role="alert">
          <p>
            The {layout ? "component-layout" : "assembled"} image could not be
            loaded. Individual parts and the group package remain available.
          </p>
          <button className="primary-button" onClick={() => setFailed(false)}>
            <RefreshCw size={14} />
            Retry image
          </button>
        </div>
      ) : (
        <a
          className="group-overview-image"
          href={assetUrl(preview.image.path)}
          target="_blank"
          rel="noreferrer"
        >
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img
            ref={checkImage}
            src={assetUrl(preview.image.path)}
            alt={
              layout
                ? `Component layout of ${group.name} — assembly placement unavailable`
                : `Fully assembled ${group.name}`
            }
            width={preview.width}
            height={preview.height}
            onError={() => setFailed(true)}
          />
        </a>
      )}
      {preview && (
        <p className="stl-evidence-note">
          {layout
            ? "Component layout — assembly placement unavailable. Not an assembled product."
            : "Saved deployed assembly rendered from the authored Blender scene."}
          Select a part to inspect its STL. This is not a photograph of a print
          or evidence of slicing or physical qualification.
        </p>
      )}
    </section>
  );
}
