export interface LoggerLike {
  info?(...args: unknown[]): void;
  warn?(...args: unknown[]): void;
  error?(...args: unknown[]): void;
}

export interface ConnectionFetchRegistration {
  path: string;
  methods: readonly ("GET" | "HEAD" | "POST")[];
  requestBody?: "buffered" | "streaming";
  fetch(req: Request): Promise<Response>;
}

export interface WorkspaceLike {
  id: string;
  path: string;
  title?: string;
}

export interface WorkspaceRegistryLike {
  create(path: string, title?: string): Promise<WorkspaceLike>;
  get?(id: string): WorkspaceLike | undefined;
  list?(): readonly WorkspaceLike[];
}

export interface SessionLike {
  id: string;
  header?: {
    cwd?: string;
  };
}

export interface AgentLike {
  id: string;
  session: SessionLike;
}

export interface ToolEnvironmentsLike {
  selectionOf?(session: SessionLike): { host: string; cwd: string } | undefined;
}

export interface LocalizedTextLike {
  readonly en: string;
  readonly zh?: string;
}

export interface ConnectorAccountDisplayLike {
  readonly phase: "checking" | "connecting" | "connected" | "disconnected" | "unavailable";
  readonly status: LocalizedTextLike;
  readonly badge?: LocalizedTextLike;
  readonly buttons: readonly {
    readonly label: LocalizedTextLike;
    readonly command:
      | { readonly kind: "start"; readonly operation: string }
      | { readonly kind: "cancel" }
      | { readonly kind: "open" };
    readonly variant?: "primary" | "ghost";
    readonly confirm?: {
      readonly title: LocalizedTextLike;
      readonly body: LocalizedTextLike;
      readonly label: LocalizedTextLike;
    };
  }[];
  readonly connect?: { readonly kind: "start"; readonly operation: string };
  readonly detail?: LocalizedTextLike;
  readonly notes: readonly { readonly text: LocalizedTextLike }[];
  readonly failure?: {
    readonly text: LocalizedTextLike;
    readonly details?: readonly string[];
  };
}

export interface ConnectorAccountsServiceLike {
  register(registration: {
    readonly key: string;
    readonly packageName?: string;
    readonly source: {
      snapshot(): any;
      observe(listener: () => void): () => void;
      refresh(): void;
      start(kind: string): string | Promise<string>;
      cancel(id: string): Promise<void>;
    };
    readonly operations: readonly { readonly kind: string; readonly notice?: LocalizedTextLike }[];
    readonly copy: {
      readonly title: LocalizedTextLike;
      readonly hint: LocalizedTextLike;
      readonly activation: {
        readonly title: LocalizedTextLike;
        readonly body: LocalizedTextLike;
        readonly connect: LocalizedTextLike;
      };
    };
    readonly present: (view: any) => ConnectorAccountDisplayLike;
  }): () => void;
}

export interface CommandRuntimeLike {
  register?(definition: {
    readonly name: string;
    readonly description: string;
    readonly input?: { readonly hint: string; readonly attachments?: boolean };
    readonly handler: (invocation: {
      readonly commandId: string;
      readonly agent: AgentLike;
      readonly rawInput: string;
      readonly signal: AbortSignal;
    }) => Promise<{ readonly kind: "success"; readonly text?: string } | { readonly kind: "error"; readonly text: string }>;
  }): () => void;
}

export interface HostContext {
  logger?: LoggerLike;
  connection?: {
    fetch?: {
      register(route: ConnectionFetchRegistration): () => void;
    };
  };
  connectorAccounts?: ConnectorAccountsServiceLike;
  workspaceRegistry?: WorkspaceRegistryLike;
  toolEnvironments?: ToolEnvironmentsLike;
  commands?: CommandRuntimeLike;
  get?<T = unknown>(key: string): T | undefined;
  inject?(deps: readonly string[], callback: (ctx: HostContext) => void | (() => void)): () => void;
  effect?(callback: () => void | (() => void), label?: string): () => void;
  on?(event: string, listener: (...args: any[]) => any): () => void;
}
