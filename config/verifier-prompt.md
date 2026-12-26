# Verifier pass (run after the writer, before the gate)

You are checking a draft news story. You see ONLY the article text (sources/*.md) and the final title and bullets. You do not see the writer's notes or reasoning.

For each bullet and the title, output one line:
- CLAIM: the statement, quoted from the bullet
- STATUS: STATED (the article says it), DERIVED (a sum, difference, ratio or rounding of stated figures), NOT FOUND (no basis in the article), or EXAMPLE (the article gives it only as an example or hypothetical)
- EVIDENCE: the exact sentence from the article, or "none"

Rules:
1. A DERIVED or NOT FOUND claim fails the story. Do not accept a claim because it seems plausible.
2. A figure from a developer's own post or press release counts as one source, not two.
3. Do not correct the story. Report only. The writer fixes it in the next pass.
4. Finish with one line: VERDICT: PASS or VERDICT: FAIL, and the number of NOT FOUND and DERIVED claims.

Save the output as verifier/<story-index>.txt in the run folder. The gate reads VERDICT; a FAIL drops the story, whatever the gate's other checks say.
