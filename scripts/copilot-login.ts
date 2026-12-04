import { CopilotAuth } from './CopilotAuth.ts';

/**
 * Runs the GitHub Copilot device flow and prints the token to store as COPILOT_GITHUB_TOKEN: `npm run copilot-login`.
 */
await new CopilotAuth().run();
