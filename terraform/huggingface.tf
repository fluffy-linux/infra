# Fluffy on the Hugging Face Hub: the fluffy-linux organization holds the
# Unkernel demo's boot disk (a btrfs seed the page reads by HTTP range
# requests).  The organization itself is made on the website, which the
# Hub API cannot do; terraform only checks it exists, and manages the
# repos in it.  Their files are content, uploaded by whatever makes them,
# not by terraform.

data "huggingface_organization" "fluffy" {
  name = "fluffy-linux"
}

# The boot-disk test (2026-12-13): a Fluffy btrfs seed booted by Unkernel
# under node from here, prompt at ~15 s.  Kept until the demo's assembly
# is planned (where the real boot disk lives and what it is named).
resource "huggingface_repo" "unkernel_test" {
  organization         = data.huggingface_organization.fluffy.name
  type                 = "dataset"
  name                 = "unkernel-test"
  visibility           = "public"
  gated                = "off"
  discussions_disabled = false
}
