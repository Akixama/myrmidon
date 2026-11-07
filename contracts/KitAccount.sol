// SPDX-License-Identifier: MIT
pragma solidity 0.8.28;

interface IERC20 {
    function balanceOf(address) external view returns (uint256);
    function allowance(address, address) external view returns (uint256);
    function approve(address, uint256) external returns (bool);
    function transfer(address, uint256) external returns (bool);
}

interface IPermit2 {
    function allowance(address user, address token, address spender) external view returns (uint160 amount, uint48 expiration, uint48 nonce);
    function approve(address token, address spender, uint160 amount, uint48 expiration) external;
}

interface IUniversalRouter {
    function execute(bytes calldata commands, bytes[] calldata inputs, uint256 deadline) external payable;
}

/// Code that wallets point to with EIP-7702. It keeps no storage.
///
/// The dev wallet calls itself to launch a token, buy for each bundle wallet in the same
/// transaction, and later sell from every wallet at once. A bundle wallet only acts when
/// called by the controller it signed for, so it never needs HYPE for gas.
contract KitAccount {
    struct Pool {
        address router; // Universal Router
        uint24 fee; // 0x800000 when the hook sets the fee
        int24 tickSpacing;
        address hooks;
    }

    struct PoolKey {
        address currency0;
        address currency1;
        uint24 fee;
        int24 tickSpacing;
        address hooks;
    }

    struct ExactInputSingleParams {
        PoolKey poolKey;
        bool zeroForOne;
        uint128 amountIn;
        uint128 amountOutMinimum;
        bytes hookData;
    }

    struct Launch {
        address factory;
        bytes data; // the launchpad's own launch() calldata
        uint256 devBuy; // HYPE sent with launch()
        Pool pool;
        address[] wallets;
        uint256[] amounts; // HYPE each wallet buys with
        uint256[] minOuts; // fewest tokens each wallet accepts
        address feeTo;
        uint256 fee;
        uint256 deadline;
    }

    struct Sell {
        address wallet; // this wallet, or a bundle wallet
        uint256 amount; // 0 sells the whole balance
        uint256 minOut; // fewest HYPE accepted
        bytes sig; // the bundle wallet's signature naming this wallet as controller; empty for self
    }

    struct Call {
        address target;
        uint256 value;
        bytes data;
    }

    address internal constant PERMIT2 = 0x000000000022D473030F116dDEE9F6B43aC78BA3;
    bytes internal constant V4_SWAP = hex"10";
    // SWAP_EXACT_IN_SINGLE, SETTLE_ALL, TAKE
    bytes internal constant SWAP_SETTLE_TAKE = hex"060c0e";

    receive() external payable {}

    modifier onlySelf() {
        require(msg.sender == address(this), "KitAccount: only self");
        _;
    }

    // ---- dev wallet ----

    /// Launches through the launchpad, then buys for each bundle wallet. Tokens go straight
    /// to each wallet. Returns the new token.
    function launch(Launch calldata l) external payable onlySelf returns (address token) {
        uint256 n = l.wallets.length;
        require(n == l.amounts.length && n == l.minOuts.length, "KitAccount: lengths");
        require(block.timestamp <= l.deadline, "KitAccount: expired");

        (bool ok, bytes memory ret) = l.factory.call{value: l.devBuy}(l.data);
        _bubble(ok, ret);
        token = abi.decode(ret, (address));

        PoolKey memory key = PoolKey(address(0), token, l.pool.fee, l.pool.tickSpacing, l.pool.hooks);
        for (uint256 i; i < n; i++) {
            _swap(l.pool.router, key, true, l.amounts[i], l.minOuts[i], address(0), token, l.wallets[i], l.deadline);
        }
        if (l.fee > 0) {
            (ok, ) = l.feeTo.call{value: l.fee}("");
            require(ok, "KitAccount: fee");
        }
    }

    /// Sells from this wallet and any bundle wallets in one transaction. HYPE goes to `to`,
    /// and the whole sale reverts if less than `minReceived` arrives.
    function sellAll(address token, Pool calldata pool, Sell[] calldata sells, address to, uint256 minReceived, uint256 deadline)
        external
        onlySelf
        returns (uint256 received)
    {
        require(block.timestamp <= deadline, "KitAccount: expired");
        uint256 before = to.balance;
        for (uint256 i; i < sells.length; i++) {
            Sell calldata s = sells[i];
            if (s.wallet == address(this)) {
                _sell(token, pool, s.amount, s.minOut, to, deadline);
            } else {
                KitAccount(payable(s.wallet)).sellFor(token, pool, s.amount, s.minOut, to, deadline, s.sig);
            }
        }
        received = to.balance - before;
        require(received >= minReceived, "KitAccount: price moved");
    }

    /// Any calls, for things like moving funds. Only the wallet itself can use it.
    function execute(Call[] calldata calls) external payable onlySelf returns (bytes[] memory rets) {
        rets = new bytes[](calls.length);
        for (uint256 i; i < calls.length; i++) {
            (bool ok, bytes memory r) = calls[i].target.call{value: calls[i].value}(calls[i].data);
            _bubble(ok, r);
            rets[i] = r;
        }
    }

    // ---- bundle wallet (called by its controller) ----

    function sellFor(address token, Pool calldata pool, uint256 amount, uint256 minOut, address to, uint256 deadline, bytes calldata sig)
        external
    {
        _requireController(sig);
        _sell(token, pool, amount, minOut, to, deadline);
    }

    /// Sends this wallet's tokens (or HYPE when token is zero) to `to`. amount 0 sends everything.
    function sweepFor(address token, uint256 amount, address to, bytes calldata sig) external {
        _requireController(sig);
        if (token == address(0)) {
            uint256 a = amount == 0 ? address(this).balance : amount;
            (bool ok, ) = to.call{value: a}("");
            require(ok, "KitAccount: send");
        } else {
            uint256 a = amount == 0 ? IERC20(token).balanceOf(address(this)) : amount;
            require(IERC20(token).transfer(to, a), "KitAccount: transfer");
        }
    }

    /// What a bundle wallet signs (EIP-191) to let `controller` run sellFor / sweepFor on it.
    function controllerDigest(address wallet, address controller) public view returns (bytes32) {
        return keccak256(abi.encode("KitAccount.controller", wallet, controller, block.chainid));
    }

    // ---- internals ----

    function _requireController(bytes calldata sig) internal view {
        require(sig.length == 65, "KitAccount: sig");
        bytes32 h = keccak256(abi.encodePacked("\x19Ethereum Signed Message:\n32", controllerDigest(address(this), msg.sender)));
        bytes32 r = bytes32(sig[0:32]);
        bytes32 s = bytes32(sig[32:64]);
        uint8 v = uint8(sig[64]);
        address signer = ecrecover(h, v, r, s);
        require(signer != address(0) && signer == address(this), "KitAccount: not controller");
    }

    function _sell(address token, Pool calldata pool, uint256 amount, uint256 minOut, address to, uint256 deadline) internal {
        uint256 a = amount == 0 ? IERC20(token).balanceOf(address(this)) : amount;
        if (a == 0) return;
        if (IERC20(token).allowance(address(this), PERMIT2) < a) IERC20(token).approve(PERMIT2, type(uint256).max);
        (uint160 allowed, uint48 exp, ) = IPermit2(PERMIT2).allowance(address(this), token, pool.router);
        if (allowed < a || exp < block.timestamp) IPermit2(PERMIT2).approve(token, pool.router, type(uint160).max, type(uint48).max);
        PoolKey memory key = PoolKey(address(0), token, pool.fee, pool.tickSpacing, pool.hooks);
        _swap(pool.router, key, false, a, minOut, token, address(0), to, deadline);
    }

    function _swap(
        address router,
        PoolKey memory key,
        bool zeroForOne,
        uint256 amountIn,
        uint256 minOut,
        address currencyIn,
        address currencyOut,
        address recipient,
        uint256 deadline
    ) internal {
        bytes[] memory params = new bytes[](3);
        params[0] = abi.encode(ExactInputSingleParams(key, zeroForOne, uint128(amountIn), uint128(minOut), ""));
        params[1] = abi.encode(currencyIn, amountIn);
        params[2] = abi.encode(currencyOut, recipient, uint256(0));
        bytes[] memory inputs = new bytes[](1);
        inputs[0] = abi.encode(SWAP_SETTLE_TAKE, params);
        IUniversalRouter(router).execute{value: currencyIn == address(0) ? amountIn : 0}(V4_SWAP, inputs, deadline);
    }

    function _bubble(bool ok, bytes memory ret) internal pure {
        if (!ok) {
            assembly {
                revert(add(ret, 32), mload(ret))
            }
        }
    }
}
