// Shared by the in-container probe and the tests that read its results.
export const LAUNCHER = "/usr/local/bin/landrun";
export const WORKSPACE = "/workspaces/assistant";
export const IMAGE = "localhost/tern-sandbox-test:dev";
export const PORTS = {
	tcpAllowed: 18080,
	tcpDenied: 18081,
	udpAllowed: 15353,
	udpDenied: 15354,
} as const;
