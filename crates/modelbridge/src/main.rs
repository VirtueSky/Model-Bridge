//! Headless `modelbridge` command (no window). The desktop app runs the same
//! code through `ModelBridge --cli …`.

fn main() {
    let mut args = std::env::args_os().skip(1).peekable();
    if args.peek().is_some_and(|a| a == "--cli") {
        args.next();
    }
    std::process::exit(modelbridge::cli::main(args));
}
