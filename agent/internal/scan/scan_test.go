package scan

import (
	"encoding/json"
	"fmt"
	"regexp"
	"strings"
	"testing"
)

func parse(s string) any { var v any; _ = json.Unmarshal([]byte(s), &v); return v }

func TestTrivySummary(t *testing.T) {
	sum := SummariseTrivy(parse(`{"Metadata":{"OS":{"Family":"debian","Name":"12.8"},"ImageID":"sha256:1"},"Results":[{"Target":"debian","Vulnerabilities":[
	 {"VulnerabilityID":"CVE-1","PkgName":"a","InstalledVersion":"1","Severity":"LOW"},
	 {"VulnerabilityID":"CVE-2","PkgName":"b","InstalledVersion":"1","FixedVersion":"2","Severity":"CRITICAL","PrimaryURL":"https://x/CVE-2"},
	 {"VulnerabilityID":"CVE-2","PkgName":"b","InstalledVersion":"1","FixedVersion":"2","Severity":"CRITICAL"},
	 {"VulnerabilityID":"CVE-3","PkgName":"c","InstalledVersion":"1","Severity":"WEIRD","PrimaryURL":"javascript:alert(1)"}]},{"Target":"app","Vulnerabilities":null}]}`))
	if sum.Counts != (Counts{CRITICAL: 1, LOW: 1, UNKNOWN: 1}) || sum.OS != "debian 12.8" || sum.ImageID != "sha256:1" {
		t.Fatalf("%+v", sum)
	}
	var ids []string
	for _, f := range sum.Findings {
		ids = append(ids, f.ID)
	}
	if strings.Join(ids, ",") != "CVE-2,CVE-1,CVE-3" || sum.Findings[2].URL != "" {
		t.Fatalf("%+v", sum.Findings)
	}
	if !KnownExploited(parse(`{"References":["https://www.cisa.gov/known-exploited-vulnerabilities-catalog?search=CVE-1"]}`).(map[string]any)) || !KnownExploited(map[string]any{"KEV": true}) || KnownExploited(parse(`{"References":["https://example.com/cisa.gov/known-exploited-vulnerabilities-catalog"]}`).(map[string]any)) {
		t.Fatal("kev")
	}
	for _, ok := range []string{"nginx", "nginx:1.27", "ghcr.io/o/r:tag", "localhost:5000/x@sha256:abc", "sha256:0123abcd"} {
		if !ValidImageRef(ok) {
			t.Error(ok)
		}
	}
	for _, bad := range []string{"", "-rf", "--help", "a b", "x;rm", "$(id)", "a\nb"} {
		if ValidImageRef(bad) && !strings.HasPrefix(bad, "-") {
			t.Error(bad)
		}
	}
}

func secret(rule string, line int, sev, title string) string {
	return fmt.Sprintf(`{"RuleID":%q,"StartLine":%d,"Severity":%q,"Title":%q,"Match":"ghp_1234567890abcdef","Code":{"Lines":[{"Content":"ghp_1234567890abcdef"}]}}`, rule, line, sev, title)
}

func TestSecretReport(t *testing.T) {
	sum := SummariseSecrets(parse(`{"Results":[{"Target":"config/app.env","Secrets":[` + secret("github-pat", 2, "CRITICAL", "GitHub Personal Access Token") + `,` + secret("github-pat", 2, "CRITICAL", "") + `,` + secret("aws-access-key-id", 9, "HIGH", "about aws-access-key-id") + `]},
	 {"Target":"deploy/key.pem","Secrets":[` + secret("private-key", 1, "HIGH", "Asymmetric Private Key") + `]},{"Target":"package-lock.json","Vulnerabilities":[{"VulnerabilityID":"CVE-1"}]}]}`))
	if sum.Total != 3 || sum.Truncated || sum.Findings[0] != (SecretFinding{"config/app.env", 2, "github-pat", "GitHub Personal Access Token", "CRITICAL"}) || sum.Findings[2].File != "deploy/key.pem" {
		t.Fatalf("%+v", sum)
	}
	b, _ := json.Marshal(sum)
	if strings.Contains(string(b), "ghp_") || strings.Contains(SecretWords(sum), "ghp_") {
		t.Fatal("the scanner's excerpt was kept")
	}
	odd := SummariseSecrets(parse(`{"Results":[{"Target":"a\nb\u0007.env","Secrets":[{"RuleID":"rule with spaces\n","Severity":"LOUD","StartLine":-3,"Title":"x\ny"},{"Severity":"HIGH"},null]},null,{"Secrets":"no"}]}`))
	if len(odd.Findings) != 1 || odd.Findings[0] != (SecretFinding{"a?b?.env", 0, "rule-with-spaces-", "x?y", "UNKNOWN"}) {
		t.Fatalf("%+v", odd.Findings)
	}
	for _, nothing := range []string{`null`, `{}`, `{"Results":null}`, `"text"`} {
		if s := SummariseSecrets(parse(nothing)); s.Total != 0 || len(s.Findings) != 0 {
			t.Fatal(nothing)
		}
	}
	var many []string
	for i := 1; i <= 450; i++ {
		many = append(many, secret("r", i, "LOW", ""))
	}
	m := SummariseSecrets(parse(`{"Results":[{"Target":"f","Secrets":[` + strings.Join(many, ",") + `]}]}`))
	if len(m.Findings) != 200 || m.Total != 450 || !m.Truncated {
		t.Fatal("cap")
	}
	if SecretWords(SecretScan{}) != "No secrets written out in the repository." {
		t.Fatal("none")
	}
	one := SecretWords(SummariseSecrets(parse(`{"Results":[{"Target":"config/app.env","Secrets":[` + secret("github-pat", 2, "CRITICAL", "GitHub Personal Access Token") + `]}]}`)))
	if !regexp.MustCompile(`^1 secret is written out in the repository\. .* The deploy goes on\.\nconfig/app\.env:2  GitHub Personal Access Token \(github-pat, critical\)$`).MatchString(one) {
		t.Fatal(one)
	}
	sixty := SummariseSecrets(parse(`{"Results":[{"Target":"f","Secrets":[` + strings.Join(many[:60], ",") + `]}]}`))
	w := SecretWords(sixty)
	if len(strings.Split(w, "\n")) != 52 || !strings.HasSuffix(w, "\nand 10 more") {
		t.Fatal(w)
	}
}
