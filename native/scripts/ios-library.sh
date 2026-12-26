#!/bin/bash
# Builds the page library for iPhone, iPad and the simulator. Needs a Mac with Xcode and Rust.
set -euo pipefail
cd "$(dirname "$0")/../qotion-doc"
export IPHONEOS_DEPLOYMENT_TARGET=16.0
rustup target add aarch64-apple-ios aarch64-apple-ios-sim
for target in aarch64-apple-ios aarch64-apple-ios-sim; do cargo build --release --locked --lib --target "$target"; done
core=../../apps/ios/Core
rm -rf "$core/Library/QotionDoc.xcframework"
mkdir -p "$core/Library"
xcodebuild -create-xcframework \
  -library target/aarch64-apple-ios/release/libqotion_doc.a -headers "$core/Sources/QotionDocFFI" \
  -library target/aarch64-apple-ios-sim/release/libqotion_doc.a -headers "$core/Sources/QotionDocFFI" \
  -output "$core/Library/QotionDoc.xcframework"
