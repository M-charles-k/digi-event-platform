import { initShell } from "../core/shell.js";
import { mountHostsStrip } from "../features/hostsstrip.js";

// About and Help are written in the HTML itself; this only adds the header behaviour and the hosts strip.
initShell();
void mountHostsStrip();
