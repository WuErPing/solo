import type { DaemonClient } from "@server/client/daemon-client";

// One watch per active reader. Install the listener before requesting the
// first chunk: an editor can replace a dependency during the transfer.
export class PreviewWatch {
  private dispose?: () => void;
  private id?: string;

  owns(id: string) { return this.id === id; }

  constructor(private client: DaemonClient | null | undefined, private cwd: string) {}

  stop() {
    this.dispose?.();
    this.dispose = undefined;
    this.id = undefined;
  }

  start(id: string, refresh: () => void) {
    this.stop();
    const client = this.client!;
    let pending = false;
    let ready = false;
    let timer: ReturnType<typeof setTimeout>;
    const schedule = () => {
      if (!ready) { pending = true; return; }
      clearTimeout(timer);
      timer = setTimeout(refresh, 175);
    };
    const unsubscribe = client.on("file_explorer_response", ({payload}) => {
      if (payload.preview?.changed && payload.requestId === "preview-change:" + id) schedule();
    });
    const release = () => {
      if (client.isConnected) {
        void client.workspaces.previewPage({cwd:this.cwd,path:"",scripts:false,stopWatch:id}).catch(() => {});
      }
    };
    const cancel = () => {
      unsubscribe();
      clearTimeout(timer);
      if (ready) release();
    };
    this.dispose = cancel;
    this.id = id;
    return {
      accept: () => {
        if (this.dispose !== cancel) return release();
        ready = true;
        if (pending) schedule();
      },
      abort: (notify: boolean) => {
        if (this.dispose === cancel) this.stop();
        if (notify) release();
      },
    };
  }
}
