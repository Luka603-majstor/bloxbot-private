import { contextBridge, ipcRenderer } from "electron";

import type {
  AppConfig,
  DesktopApi,
  MainErrorReport,
  OpenCodeStartupProgress,
} from "../src/types/desktop";
import type { ExplorerTreeUpdate } from "../src/lib/explorer";
import { channels } from "./channels";

const api: DesktopApi = {
  getAdaptiveSystemReport: () => ipcRenderer.invoke(channels.getAdaptiveSystemReport),
  getAssetManagerStatus: () => ipcRenderer.invoke(channels.getAssetManagerStatus),
  startAssetManager: () => ipcRenderer.invoke(channels.startAssetManager),
  stopAssetManager: () => ipcRenderer.invoke(channels.stopAssetManager),
  getAssetManagerSystem: () => ipcRenderer.invoke(channels.getAssetManagerSystem),
  listAssetTasks: () => ipcRenderer.invoke(channels.listAssetTasks),
  listRecoverableAssetTasks: () => ipcRenderer.invoke(channels.listRecoverableAssetTasks),
  resumeAssetTask: (taskId) => ipcRenderer.invoke(channels.resumeAssetTask, taskId),
  listWorldAreas: () => ipcRenderer.invoke(channels.listWorldAreas),
  getWorldArea: (areaKey) => ipcRenderer.invoke(channels.getWorldArea, areaKey),
  getAssetHistory: (assetId) => ipcRenderer.invoke(channels.getAssetHistory, assetId),
  getManagedAssetPreview: (assetId) => ipcRenderer.invoke(channels.getManagedAssetPreview, assetId),
  getManagedAssetModel: (assetId) => ipcRenderer.invoke(channels.getManagedAssetModel, assetId),
  getLiveBlenderMcpStatus: () => ipcRenderer.invoke(channels.getLiveBlenderMcpStatus),
  connectLiveBlenderMcp: () => ipcRenderer.invoke(channels.connectLiveBlenderMcp),
  disconnectLiveBlenderMcp: () => ipcRenderer.invoke(channels.disconnectLiveBlenderMcp),
  importManagedAsset: () => ipcRenderer.invoke(channels.importManagedAsset),
  exportManagedAsset: (assetId) => ipcRenderer.invoke(channels.exportManagedAsset, assetId),
  createAssetTask: (task) => ipcRenderer.invoke(channels.createAssetTask, task),
  createAgentTask: (agentId, task) => ipcRenderer.invoke(channels.createAgentTask, agentId, task),
  runRobloxRuntimeTest: (studioId) => ipcRenderer.invoke(channels.runRobloxRuntimeTest, studioId),
  cancelAssetTask: (taskId) => ipcRenderer.invoke(channels.cancelAssetTask, taskId),
  listManagedAssets: () => ipcRenderer.invoke(channels.listManagedAssets),
  getOpenCodeInfo: () => ipcRenderer.invoke(channels.getOpenCodeInfo),
  getOpenCodeInstallFolder: () => ipcRenderer.invoke(channels.getOpenCodeInstallFolder),
  getStudioMcpStatus: () => ipcRenderer.invoke(channels.getStudioMcpStatus),
  getVisualEngineReport: () => ipcRenderer.invoke(channels.getVisualEngineReport),
  onOpenCodeStartupProgress: (listener) => {
    const handleProgress = (_event: Electron.IpcRendererEvent, progress: OpenCodeStartupProgress) =>
      listener(progress);
    ipcRenderer.on(channels.openCodeStartupProgress, handleProgress);
    return () => ipcRenderer.removeListener(channels.openCodeStartupProgress, handleProgress);
  },
  getVersion: () => ipcRenderer.invoke(channels.getVersion),
  getInstructionFiles: () => ipcRenderer.invoke(channels.getInstructionFiles),
  openUrl: (url) => ipcRenderer.invoke(channels.openUrl, url),
  loadConfig: () => ipcRenderer.invoke(channels.loadConfig),
  patchConfig: (patch: Partial<AppConfig>) => ipcRenderer.invoke(channels.patchConfig, patch),
  setSystemPrompt: (systemPrompt) => ipcRenderer.invoke(channels.setSystemPrompt, systemPrompt),
  checkForUpdate: () => ipcRenderer.invoke(channels.checkForUpdate),
  installUpdate: () => ipcRenderer.invoke(channels.installUpdate),
  relaunch: () => ipcRenderer.invoke(channels.relaunch),
  showSystemNotification: (notification) =>
    ipcRenderer.invoke(channels.showSystemNotification, notification),
  openNotificationSettings: () => ipcRenderer.invoke(channels.openNotificationSettings),
  onSystemNotificationClick: (listener) => {
    const handleClick = (_event: Electron.IpcRendererEvent, id: string) => listener(id);
    ipcRenderer.on(channels.systemNotificationClicked, handleClick);
    return () => ipcRenderer.removeListener(channels.systemNotificationClicked, handleClick);
  },
  syncExplorerTree: (studioId, request) =>
    ipcRenderer.invoke(channels.syncExplorerTree, studioId, request),
  onExplorerTreeUpdate: (listener) => {
    const handleUpdate = (_event: Electron.IpcRendererEvent, update: ExplorerTreeUpdate) =>
      listener(update);
    ipcRenderer.on(channels.explorerTreeUpdate, handleUpdate);
    return () => ipcRenderer.removeListener(channels.explorerTreeUpdate, handleUpdate);
  },
  readInstructions: () => ipcRenderer.invoke(channels.readInstructions),
  saveInstructions: (text) => ipcRenderer.invoke(channels.saveInstructions, text),
  getExplorerNodeDetails: (studioId, request) =>
    ipcRenderer.invoke(channels.getExplorerNodeDetails, studioId, request),
  editExplorerObject: (studioId, edit) =>
    ipcRenderer.invoke(channels.editExplorerObject, studioId, edit),
  rollbackStudioExplorerEdit: (studioId, changeId) =>
    ipcRenderer.invoke(channels.rollbackStudioExplorerEdit, studioId, changeId),
  rollbackStudioScriptChange: (studioId, changeId) =>
    ipcRenderer.invoke(channels.rollbackStudioScriptChange, studioId, changeId),
  decideStudioAssetInsertion: (studioId, assetId, approved) =>
    ipcRenderer.invoke(channels.decideStudioAssetInsertion, studioId, assetId, approved),
  listPendingStudioScriptReviews: (studioId) =>
    ipcRenderer.invoke(channels.listPendingStudioScriptReviews, studioId),
  decideStudioScriptReview: (studioId, reviewId, approved) =>
    ipcRenderer.invoke(channels.decideStudioScriptReview, studioId, reviewId, approved),
  getStudioBuildPlan: (studioId) => ipcRenderer.invoke(channels.getStudioBuildPlan, studioId),
  discoverStudioTargets: () => ipcRenderer.invoke(channels.discoverStudioTargets),
  selectStudioTarget: (targetKey) => ipcRenderer.invoke(channels.selectStudioTarget, targetKey),
  onMainError: (listener) => {
    const handleError = (_event: Electron.IpcRendererEvent, report: MainErrorReport) =>
      listener(report);
    ipcRenderer.on(channels.mainError, handleError);
    // Errors from before the window was listening are buffered in main until this arrives.
    ipcRenderer.send(channels.mainErrorReady);
    return () => ipcRenderer.removeListener(channels.mainError, handleError);
  },
};

contextBridge.exposeInMainWorld("bloxbot", api);
