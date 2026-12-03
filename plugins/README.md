# Plugins

Generated plugins, one directory per agent plugin: `plugins/<agentId>/<pluginId>/`.

A plugin records the vendor set, the merged MCP servers, and the exposed tools. It is reproducible
from `plugin.json` plus the referenced vendor MCP definitions; binary or bundled output is stored
outside git and referenced by digest.
