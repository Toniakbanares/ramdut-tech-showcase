# Architecture rules
- Preserve the existing Lab, Imagine, Studio and sharing routes; add provider capabilities without rebuilding them.
- Use RamuMascot for the mascot so every view renders the same source asset.
- New private Studio creations go through the authenticated studio-ai boundary and studio_generations; only server-held credentials call providers.
- Store private generated assets in studio-assets, using server-issued signed URLs after ownership checks; public lab-shares remains for explicit existing sharing.
- Reserve new Studio requests atomically by user and request ID before provider calls to enforce throttling and prevent duplicate billing.
- Keep direct OpenAI provider code in studio-ai/provider.ts; APIQIK, audio and music must stay unavailable until their current contracts are implemented and verified.