export namespace app {
	
	export class BbpModule {
	    module: string;
	    version: string;
	    enabled: boolean;
	    textureFolder: string;
	    path: string;
	
	    static createFrom(source: any = {}) {
	        return new BbpModule(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.module = source["module"];
	        this.version = source["version"];
	        this.enabled = source["enabled"];
	        this.textureFolder = source["textureFolder"];
	        this.path = source["path"];
	    }
	}
	export class BbpRelease {
	    tag: string;
	    assetName: string;
	    url: string;
	    size: number;
	
	    static createFrom(source: any = {}) {
	        return new BbpRelease(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.tag = source["tag"];
	        this.assetName = source["assetName"];
	        this.url = source["url"];
	        this.size = source["size"];
	    }
	}
	export class BlenderProbe {
	    version: string;
	    extensionsDir: string;
	    bbp: BbpModule[];
	
	    static createFrom(source: any = {}) {
	        return new BlenderProbe(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.version = source["version"];
	        this.extensionsDir = source["extensionsDir"];
	        this.bbp = this.convertValues(source["bbp"], BbpModule);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class Capabilities {
	    selfUpdate: boolean;
	    portableUpdate: boolean;
	
	    static createFrom(source: any = {}) {
	        return new Capabilities(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.selfUpdate = source["selfUpdate"];
	        this.portableUpdate = source["portableUpdate"];
	    }
	}
	export class DialogFilter {
	    name: string;
	    extensions: string[];
	
	    static createFrom(source: any = {}) {
	        return new DialogFilter(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.extensions = source["extensions"];
	    }
	}
	export class GameLogContent {
	    path: string;
	    exists: boolean;
	    content: string;
	    totalSize: number;
	    modTime: number;
	    truncated: boolean;
	
	    static createFrom(source: any = {}) {
	        return new GameLogContent(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.exists = source["exists"];
	        this.content = source["content"];
	        this.totalSize = source["totalSize"];
	        this.modTime = source["modTime"];
	        this.truncated = source["truncated"];
	    }
	}
	export class GameLogSource {
	    id: string;
	    name: string;
	    category: string;
	    path: string;
	    relPath: string;
	    exists: boolean;
	    size: number;
	    modTime: number;
	
	    static createFrom(source: any = {}) {
	        return new GameLogSource(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.category = source["category"];
	        this.path = source["path"];
	        this.relPath = source["relPath"];
	        this.exists = source["exists"];
	        this.size = source["size"];
	        this.modTime = source["modTime"];
	    }
	}
	export class ManagedFile {
	    name: string;
	    size: number;
	
	    static createFrom(source: any = {}) {
	        return new ManagedFile(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.size = source["size"];
	    }
	}
	export class OpenDialogOptions {
	    title: string;
	    directory: boolean;
	    multiple: boolean;
	    defaultPath: string;
	    filters: DialogFilter[];
	
	    static createFrom(source: any = {}) {
	        return new OpenDialogOptions(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.title = source["title"];
	        this.directory = source["directory"];
	        this.multiple = source["multiple"];
	        this.defaultPath = source["defaultPath"];
	        this.filters = this.convertValues(source["filters"], DialogFilter);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class PortableUpdate {
	    version: string;
	    notes: string;
	    size: number;
	    ready: boolean;
	
	    static createFrom(source: any = {}) {
	        return new PortableUpdate(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.version = source["version"];
	        this.notes = source["notes"];
	        this.size = source["size"];
	        this.ready = source["ready"];
	    }
	}
	export class RecordingStorage {
	    bufferSize: number;
	    diskFree: number;
	
	    static createFrom(source: any = {}) {
	        return new RecordingStorage(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.bufferSize = source["bufferSize"];
	        this.diskFree = source["diskFree"];
	    }
	}
	export class RecordingTimelineGroup {
	    contentStartMs: number;
	    durationMs: number;
	    url: string;
	
	    static createFrom(source: any = {}) {
	        return new RecordingTimelineGroup(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.contentStartMs = source["contentStartMs"];
	        this.durationMs = source["durationMs"];
	        this.url = source["url"];
	    }
	}
	export class RecordingTimeline {
	    token: string;
	    totalMs: number;
	    windowMs: number;
	    sessions: recording.SnapshotSession[];
	    groups: RecordingTimelineGroup[];
	
	    static createFrom(source: any = {}) {
	        return new RecordingTimeline(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.token = source["token"];
	        this.totalMs = source["totalMs"];
	        this.windowMs = source["windowMs"];
	        this.sessions = this.convertValues(source["sessions"], recording.SnapshotSession);
	        this.groups = this.convertValues(source["groups"], RecordingTimelineGroup);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class ResourceFile {
	    path: string;
	    kind: string;
	    size: number;
	    sha256: string;
	
	    static createFrom(source: any = {}) {
	        return new ResourceFile(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.kind = source["kind"];
	        this.size = source["size"];
	        this.sha256 = source["sha256"];
	    }
	}
	export class SaveDialogOptions {
	    title: string;
	    defaultPath: string;
	    filters: DialogFilter[];
	
	    static createFrom(source: any = {}) {
	        return new SaveDialogOptions(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.title = source["title"];
	        this.defaultPath = source["defaultPath"];
	        this.filters = this.convertValues(source["filters"], DialogFilter);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class SkyboxFile {
	    path: string;
	    direction: string;
	
	    static createFrom(source: any = {}) {
	        return new SkyboxFile(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.direction = source["direction"];
	    }
	}
	export class SkyboxAnalysisResult {
	    files: SkyboxFile[];
	    directions: string[];
	
	    static createFrom(source: any = {}) {
	        return new SkyboxAnalysisResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.files = this.convertValues(source["files"], SkyboxFile);
	        this.directions = source["directions"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class VanillaFileState {
	    path: string;
	    group: string;
	    reason: string;
	
	    static createFrom(source: any = {}) {
	        return new VanillaFileState(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.path = source["path"];
	        this.group = source["group"];
	        this.reason = source["reason"];
	    }
	}
	export class WineStatus {
	    required: boolean;
	    installed: boolean;
	    source?: string;
	    path?: string;
	    version?: string;
	    bundledVersion?: string;
	    prefixReady: boolean;
	    prefix?: string;
	    rosetta: boolean;
	    customPath?: string;
	
	    static createFrom(source: any = {}) {
	        return new WineStatus(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.required = source["required"];
	        this.installed = source["installed"];
	        this.source = source["source"];
	        this.path = source["path"];
	        this.version = source["version"];
	        this.bundledVersion = source["bundledVersion"];
	        this.prefixReady = source["prefixReady"];
	        this.prefix = source["prefix"];
	        this.rosetta = source["rosetta"];
	        this.customPath = source["customPath"];
	    }
	}

}

export namespace ballance {
	
	export class BallanceHighscore {
	    player: string;
	    score: number;
	
	    static createFrom(source: any = {}) {
	        return new BallanceHighscore(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.player = source["player"];
	        this.score = source["score"];
	    }
	}
	export class BallanceOptions {
	    volume: number;
	    syncToScreen: boolean;
	    keyForward: number;
	    keyBackward: number;
	    keyLeft: number;
	    keyRight: number;
	    keyRotateCam: number;
	    keyLiftCam: number;
	    invertCamRotation: boolean;
	    cloudLayer: boolean;
	    lastPlayer: string;
	    levelLock: boolean[];
	    highscores: BallanceHighscore[][];
	
	    static createFrom(source: any = {}) {
	        return new BallanceOptions(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.volume = source["volume"];
	        this.syncToScreen = source["syncToScreen"];
	        this.keyForward = source["keyForward"];
	        this.keyBackward = source["keyBackward"];
	        this.keyLeft = source["keyLeft"];
	        this.keyRight = source["keyRight"];
	        this.keyRotateCam = source["keyRotateCam"];
	        this.keyLiftCam = source["keyLiftCam"];
	        this.invertCamRotation = source["invertCamRotation"];
	        this.cloudLayer = source["cloudLayer"];
	        this.lastPlayer = source["lastPlayer"];
	        this.levelLock = source["levelLock"];
	        this.highscores = this.convertValues(source["highscores"], BallanceHighscore);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class BrpManifest {
	    manifest_version: number;
	    category: string;
	    name?: string;
	    author?: string;
	    authors?: string[];
	    description?: string;
	    dependencies?: string[];
	
	    static createFrom(source: any = {}) {
	        return new BrpManifest(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.manifest_version = source["manifest_version"];
	        this.category = source["category"];
	        this.name = source["name"];
	        this.author = source["author"];
	        this.authors = source["authors"];
	        this.description = source["description"];
	        this.dependencies = source["dependencies"];
	    }
	}
	export class BrpInfo {
	    manifest: BrpManifest;
	    contentEntries: string[];
	    contentFiles: string[];
	
	    static createFrom(source: any = {}) {
	        return new BrpInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.manifest = this.convertValues(source["manifest"], BrpManifest);
	        this.contentEntries = source["contentEntries"];
	        this.contentFiles = source["contentFiles"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	export class BrpInstallResult {
	    manifest: BrpManifest;
	    installedPaths: string[];
	    targetDescription: string;
	    installedModFormats: string[];
	    modLoader: string;
	    modVariantMismatch: boolean;
	
	    static createFrom(source: any = {}) {
	        return new BrpInstallResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.manifest = this.convertValues(source["manifest"], BrpManifest);
	        this.installedPaths = source["installedPaths"];
	        this.targetDescription = source["targetDescription"];
	        this.installedModFormats = source["installedModFormats"];
	        this.modLoader = source["modLoader"];
	        this.modVariantMismatch = source["modVariantMismatch"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class ConfigEntry {
	    name: string;
	    description: string;
	    datatype: string;
	    value: string;
	
	    static createFrom(source: any = {}) {
	        return new ConfigEntry(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.description = source["description"];
	        this.datatype = source["datatype"];
	        this.value = source["value"];
	    }
	}
	export class LoaderInfo {
	    version?: string;
	    enabled: boolean;
	
	    static createFrom(source: any = {}) {
	        return new LoaderInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.version = source["version"];
	        this.enabled = source["enabled"];
	    }
	}
	export class PlayerInfo {
	    newPlayer: boolean;
	    renderOptions: boolean;
	    version?: string;
	
	    static createFrom(source: any = {}) {
	        return new PlayerInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.newPlayer = source["newPlayer"];
	        this.renderOptions = source["renderOptions"];
	        this.version = source["version"];
	    }
	}
	export class GameComponents {
	    player: PlayerInfo;
	    bml?: LoaderInfo;
	    bmlp?: LoaderInfo;
	
	    static createFrom(source: any = {}) {
	        return new GameComponents(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.player = this.convertValues(source["player"], PlayerInfo);
	        this.bml = this.convertValues(source["bml"], LoaderInfo);
	        this.bmlp = this.convertValues(source["bmlp"], LoaderInfo);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class ModConfig {
	    categories: Record<string, string>;
	    entries: Record<string, Array<ConfigEntry>>;
	    order?: string[];
	
	    static createFrom(source: any = {}) {
	        return new ModConfig(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.categories = source["categories"];
	        this.entries = this.convertValues(source["entries"], Array<ConfigEntry>, true);
	        this.order = source["order"];
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}

}

export namespace netcfg {
	
	export class NetworkConfig {
	    mode: string;
	    proxy: string;
	
	    static createFrom(source: any = {}) {
	        return new NetworkConfig(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.mode = source["mode"];
	        this.proxy = source["proxy"];
	    }
	}
	export class NetworkTestResult {
	    ok: boolean;
	    exitKind: string;
	    exitProxy?: string;
	    exitSource?: string;
	    url: string;
	    status: number;
	    elapsedMs: number;
	    error?: string;
	
	    static createFrom(source: any = {}) {
	        return new NetworkTestResult(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.ok = source["ok"];
	        this.exitKind = source["exitKind"];
	        this.exitProxy = source["exitProxy"];
	        this.exitSource = source["exitSource"];
	        this.url = source["url"];
	        this.status = source["status"];
	        this.elapsedMs = source["elapsedMs"];
	        this.error = source["error"];
	    }
	}

}

export namespace recording {
	
	export class RecordingFile {
	    name: string;
	    path: string;
	    size: number;
	    modTime: number;
	    durationMs: number;
	
	    static createFrom(source: any = {}) {
	        return new RecordingFile(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.name = source["name"];
	        this.path = source["path"];
	        this.size = source["size"];
	        this.modTime = source["modTime"];
	        this.durationMs = source["durationMs"];
	    }
	}
	export class Session {
	    id: number;
	    startMs: number;
	    endMs: number;
	    fragments: number;
	    bytes: number;
	    hasInit: boolean;
	
	    static createFrom(source: any = {}) {
	        return new Session(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.startMs = source["startMs"];
	        this.endMs = source["endMs"];
	        this.fragments = source["fragments"];
	        this.bytes = source["bytes"];
	        this.hasInit = source["hasInit"];
	    }
	}
	export class RingInfo {
	    exists: boolean;
	    path: string;
	    fileSize: number;
	    capacity: number;
	    used: number;
	    windowMs: number;
	    startMs: number;
	    endMs: number;
	    sessions: Session[];
	
	    static createFrom(source: any = {}) {
	        return new RingInfo(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.exists = source["exists"];
	        this.path = source["path"];
	        this.fileSize = source["fileSize"];
	        this.capacity = source["capacity"];
	        this.used = source["used"];
	        this.windowMs = source["windowMs"];
	        this.startMs = source["startMs"];
	        this.endMs = source["endMs"];
	        this.sessions = this.convertValues(source["sessions"], Session);
	    }
	
		convertValues(a: any, classs: any, asMap: boolean = false): any {
		    if (!a) {
		        return a;
		    }
		    if (a.slice && a.map) {
		        return (a as any[]).map(elem => this.convertValues(elem, classs));
		    } else if ("object" === typeof a) {
		        if (asMap) {
		            for (const key of Object.keys(a)) {
		                a[key] = new classs(a[key]);
		            }
		            return a;
		        }
		        return new classs(a);
		    }
		    return a;
		}
	}
	
	export class SnapshotSession {
	    id: number;
	    group: number;
	    contentStartMs: number;
	    durationMs: number;
	    wallStartMs: number;
	    wallEndMs: number;
	
	    static createFrom(source: any = {}) {
	        return new SnapshotSession(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.group = source["group"];
	        this.contentStartMs = source["contentStartMs"];
	        this.durationMs = source["durationMs"];
	        this.wallStartMs = source["wallStartMs"];
	        this.wallEndMs = source["wallEndMs"];
	    }
	}

}

export namespace win32 {
	
	export class AudioDevice {
	    id: string;
	    name: string;
	    default: boolean;
	
	    static createFrom(source: any = {}) {
	        return new AudioDevice(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.id = source["id"];
	        this.name = source["name"];
	        this.default = source["default"];
	    }
	}
	export class Resolution {
	    width: number;
	    height: number;
	
	    static createFrom(source: any = {}) {
	        return new Resolution(source);
	    }
	
	    constructor(source: any = {}) {
	        if ('string' === typeof source) source = JSON.parse(source);
	        this.width = source["width"];
	        this.height = source["height"];
	    }
	}

}

