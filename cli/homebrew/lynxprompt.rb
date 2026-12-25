# typed: false
# frozen_string_literal: true

class Lynxprompt < Formula
  desc "Keep, version and share the files that steer coding agents"
  homepage "https://lynxprompt.com"
  url "https://registry.npmjs.org/lynxprompt/-/lynxprompt-0.1.0.tgz"
  sha256 "ee2cbc96b97847189702c0312928fcdb8dd715b4bb60b4cee473f936a5699411"
  license "AGPL-3.0-or-later"

  depends_on "node@22"

  def install
    system "npm", "install", *std_npm_args
    bin.install_symlink Dir["#{libexec}/bin/*"]
  end

  test do
    assert_equal version.to_s, shell_output("#{bin}/lynxprompt --version").strip
  end
end


