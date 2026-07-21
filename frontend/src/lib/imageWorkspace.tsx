import { createContext, useCallback, useContext, useEffect, useRef } from "react";

interface ImageWorkspaceValue {
  files: File[];
  activeTool: string;
  addFiles: (files: File[]) => void;
}

const ImageWorkspaceContext = createContext<ImageWorkspaceValue>({
  files: [],
  activeTool: "",
  addFiles: () => {},
});

export const imageFileKey = (file: File) =>
  `${file.name}\u0000${file.size}\u0000${file.lastModified}`;

export const ImageWorkspaceProvider = ImageWorkspaceContext.Provider;

// Each tool imports a shared file at most once. Publishing marks the source
// tool first, preventing its own workspace update from adding a duplicate.
// Hidden tools defer decoding/previews until the user actually opens them.
export function useImageWorkspaceBridge(
  toolId: string,
  importFiles: (files: File[]) => void | Promise<void>,
) {
  const workspace = useContext(ImageWorkspaceContext);
  const importedKeys = useRef(new Set<string>());

  useEffect(() => {
    if (workspace.activeTool !== toolId) return;
    const missing = workspace.files.filter(file => !importedKeys.current.has(imageFileKey(file)));
    if (missing.length === 0) return;
    missing.forEach(file => importedKeys.current.add(imageFileKey(file)));
    void importFiles(missing);
  }, [importFiles, toolId, workspace.activeTool, workspace.files]);

  const publishFiles = useCallback((files: File[]) => {
    files.forEach(file => importedKeys.current.add(imageFileKey(file)));
    workspace.addFiles(files);
  }, [workspace]);

  return { publishFiles };
}
