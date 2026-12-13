// SPDX-License-Identifier: MIT
pragma solidity ^0.8.27;

interface IMintableUSDT {
    function mint(address to, uint256 amount) external;
    function approve(address spender, uint256 amount) external returns (bool);
}

interface IConfidentialWrapper {
    function wrap(address to, uint256 amount) external;
}

/// @title Test-token faucet for One Wrong Step
/// @notice One transaction instead of three: mints mock USDT (public mint on Zama's Sepolia mock) and wraps it
/// straight into the caller's confidential cUSDT balance.
contract Faucet {
    uint256 public constant DRIP = 100 * 1e6; // 100 cUSDT (6 decimals)
    IMintableUSDT public immutable usdt;
    IConfidentialWrapper public immutable cusdt;

    constructor(IMintableUSDT usdt_, IConfidentialWrapper cusdt_) {
        usdt = usdt_;
        cusdt = cusdt_;
    }

    function drip() external {
        usdt.mint(address(this), DRIP);
        usdt.approve(address(cusdt), DRIP);
        cusdt.wrap(msg.sender, DRIP);
    }
}
